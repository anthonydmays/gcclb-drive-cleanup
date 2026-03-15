import { google, drive_v3 } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import type { DriveFile, BatchItemResult } from './types.js';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const BATCH_URL = 'https://www.googleapis.com/batch/drive/v3';
const MAX_BATCH_SIZE = 100;

// Required on files.list to surface shared-drive items
const LIST_PARAMS = {
  supportsAllDrives: true,
  includeItemsFromAllDrives: true,
};

export function getDriveClient(auth: OAuth2Client): drive_v3.Drive {
  return google.drive({ version: 'v3', auth });
}

/**
 * List all children of a given folder, handling pagination automatically.
 * Optionally filter to folders-only or by a name pattern.
 */
export async function listChildren(
  drive: drive_v3.Drive,
  parentId: string,
  options: { foldersOnly?: boolean; nameContains?: string } = {}
): Promise<DriveFile[]> {
  const results: DriveFile[] = [];

  let pageToken: string | undefined;

  const queryParts = [`'${parentId}' in parents`, 'trashed = false'];
  if (options.foldersOnly) {
    queryParts.push(`mimeType = '${FOLDER_MIME}'`);
  }
  if (options.nameContains) {
    queryParts.push(`name contains '${options.nameContains}'`);
  }

  const q = queryParts.join(' and ');

  do {
    const res = await drive.files.list({
      ...LIST_PARAMS,
      q,
      fields: 'nextPageToken, files(id, name, mimeType)',
      pageSize: 1000,
      ...(pageToken ? { pageToken } : {}),
    });

    const files = res.data.files ?? [];
    for (const f of files) {
      if (f.id && f.name && f.mimeType) {
        results.push({ id: f.id, name: f.name, mimeType: f.mimeType });
      }
    }

    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);

  return results;
}

// ── Batch API helpers ─────────────────────────────────────────────────────────

/**
 * Build the multipart/mixed body for a batch request.
 * Each sub-request is an embedded HTTP request inside a MIME part.
 */
function buildBatchBody(
  boundary: string,
  requests: { method: string; path: string; body?: object }[]
): string {
  const parts = requests.map((req, i) => {
    const lines = [
      `--${boundary}`,
      'Content-Type: application/http',
      `Content-ID: <item-${i}>`,
      '',
      `${req.method} ${req.path} HTTP/1.1`,
    ];
    if (req.body) {
      lines.push('Content-Type: application/json', '', JSON.stringify(req.body));
    } else {
      lines.push('');
    }
    return lines.join('\r\n');
  });

  return parts.join('\r\n') + `\r\n--${boundary}--`;
}

/**
 * Parse the multipart/mixed batch response into per-item results.
 * Each part contains an HTTP response line (e.g. "HTTP/1.1 204 No Content").
 */
function parseBatchResponse(
  body: string,
  boundary: string,
  fileIds: string[]
): BatchItemResult[] {
  const results: BatchItemResult[] = [];

  // Split on the boundary; first element is empty, last is the closing "--"
  const parts = body.split(`--${boundary}`).slice(1, -1);

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const fileId = fileIds[i];

    // Find the embedded HTTP status line: "HTTP/1.1 <status> <reason>"
    const statusMatch = part.match(/HTTP\/1\.1\s+(\d+)/);
    const status = statusMatch ? parseInt(statusMatch[1], 10) : 500;
    const ok = status >= 200 && status < 300;

    let error: string | undefined;
    if (!ok) {
      // Try to extract JSON error body
      const jsonMatch = part.match(/\{[\s\S]*"error"[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]);
          const apiErr = parsed.error;
          const reason = apiErr?.errors?.[0]?.reason;
          error = reason
            ? `${apiErr.message} (reason: ${reason})`
            : apiErr?.message ?? `HTTP ${status}`;
        } catch {
          error = `HTTP ${status}`;
        }
      } else {
        error = `HTTP ${status}`;
      }
    }

    results.push({ fileId, status, ok, error });
  }

  return results;
}

/**
 * Send a single batch of requests to the Drive API batch endpoint.
 */
async function sendBatch(
  auth: OAuth2Client,
  requests: { method: string; path: string; body?: object }[],
  fileIds: string[]
): Promise<BatchItemResult[]> {
  const boundary = `batch_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const body = buildBatchBody(boundary, requests);

  const res = await auth.request<string>({
    url: BATCH_URL,
    method: 'POST',
    headers: { 'Content-Type': `multipart/mixed; boundary=${boundary}` },
    body,
    responseType: 'text',
  });

  // Extract the response boundary from the Content-Type header
  const ct = typeof res.headers.get === 'function'
    ? (res.headers.get('content-type') ?? '')
    : String((res.headers as unknown as Record<string, string>)['content-type'] ?? '');
  const resBoundaryMatch = ct.match(/boundary=(.+)/);
  const resBoundary = resBoundaryMatch ? resBoundaryMatch[1].trim() : boundary;

  return parseBatchResponse(res.data, resBoundary, fileIds);
}

/**
 * Batch-trash files using the Drive API batch endpoint.
 * Sends up to 100 files per batch call; handles chunking automatically.
 */
export async function batchTrashFiles(
  auth: OAuth2Client,
  fileIds: string[]
): Promise<BatchItemResult[]> {
  const allResults: BatchItemResult[] = [];

  for (let i = 0; i < fileIds.length; i += MAX_BATCH_SIZE) {
    const chunk = fileIds.slice(i, i + MAX_BATCH_SIZE);
    const requests = chunk.map((id) => ({
      method: 'PATCH',
      path: `/drive/v3/files/${id}?supportsAllDrives=true`,
      body: { trashed: true },
    }));

    const results = await sendBatch(auth, requests, chunk);
    allResults.push(...results);
  }

  return allResults;
}

/**
 * Batch-delete files permanently using the Drive API batch endpoint.
 * Requires Manager (Organizer) role on shared drives.
 * Sends up to 100 files per batch call; handles chunking automatically.
 */
export async function batchDeleteFiles(
  auth: OAuth2Client,
  fileIds: string[]
): Promise<BatchItemResult[]> {
  const allResults: BatchItemResult[] = [];

  for (let i = 0; i < fileIds.length; i += MAX_BATCH_SIZE) {
    const chunk = fileIds.slice(i, i + MAX_BATCH_SIZE);
    const requests = chunk.map((id) => ({
      method: 'DELETE',
      path: `/drive/v3/files/${id}?supportsAllDrives=true`,
    }));

    const results = await sendBatch(auth, requests, chunk);
    allResults.push(...results);
  }

  return allResults;
}
