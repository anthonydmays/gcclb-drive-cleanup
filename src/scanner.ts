import type { drive_v3 } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import { listChildren, batchTrashFiles, batchDeleteFiles } from './drive.js';
import type { Config, DeleteTarget, PeriodFilter, BatchItemResult } from './types.js';


/**
 * Parse a folder name like "03-March" into its month number (3).
 * Returns undefined if the name doesn't match the expected pattern.
 */
function parseMonthFolder(name: string): number | undefined {
  const match = name.match(/^(\d{2})-/);
  if (!match) return undefined;
  const num = parseInt(match[1], 10);
  return num >= 1 && num <= 12 ? num : undefined;
}

/**
 * Parse a folder name like "2026" into a year number.
 * Returns undefined if the name doesn't match.
 */
function parseYearFolder(name: string): number | undefined {
  const match = name.match(/^(\d{4})$/);
  return match ? parseInt(match[1], 10) : undefined;
}

/**
 * Determine whether a month folder (e.g. "03-March") should be visited.
 */
function monthMatchesAnyPeriod(monthNum: number, periods: PeriodFilter[]): boolean {
  return periods.some((p) => {
    // If the period specifies a month, it must match; otherwise any month qualifies.
    return p.month === undefined || p.month === monthNum;
  });
}

/**
 * Walk the Drive folder tree and collect all *.dra folders matching the
 * configured period filters.
 *
 * Expected layout:
 *   <parentFolderId>
 *   └── YYYY/
 *       └── MM-MonthName/
 *           └── <any subfolder>/          ← no name filter applied here
 *               └── 03-Working Projects/
 *                   └── *.dra   <-- targets
 */
export async function findDraFolders(
  drive: drive_v3.Drive,
  config: Config
): Promise<DeleteTarget[]> {
  const targets: DeleteTarget[] = [];

  // ── Level 1: Year folders ────────────────────────────────────────────────
  const yearFolders = await listChildren(drive, config.parentFolderId, { foldersOnly: true });

  for (const yearFolder of yearFolders) {
    const year = parseYearFolder(yearFolder.name);
    if (year === undefined) continue;

    // Filter to years that appear in at least one period filter
    const matchingPeriods = config.periods.filter((p) => p.year === year);
    if (matchingPeriods.length === 0) continue;

    console.log(`  📁 Year: ${yearFolder.name}`);

    // ── Level 2: Month folders ─────────────────────────────────────────────
    const monthFolders = await listChildren(drive, yearFolder.id, { foldersOnly: true });

    for (const monthFolder of monthFolders) {
      const monthNum = parseMonthFolder(monthFolder.name);
      if (monthNum === undefined) continue;

      if (!monthMatchesAnyPeriod(monthNum, matchingPeriods)) continue;

      console.log(`    📁 Month: ${monthFolder.name}`);

      // ── Level 3: Service folders (no name filter — any subfolder qualifies) ─
      const serviceFolders = await listChildren(drive, monthFolder.id, { foldersOnly: true });

      for (const serviceFolder of serviceFolders) {
        const workingProjectsFolders = await listChildren(drive, serviceFolder.id, {
          foldersOnly: true,
        });

        const workingProjects = workingProjectsFolders.find((f) =>
          /^03-Working Projects$/i.test(f.name)
        );
        if (!workingProjects) continue;

        // ── Level 5: *.dra folders ─────────────────────────────────────
        const draFolders = await listChildren(drive, workingProjects.id, { foldersOnly: true });

        for (const dra of draFolders) {
          if (!dra.name.endsWith('.dra')) continue;

          const fullPath = [
            yearFolder.name,
            monthFolder.name,
            serviceFolder.name,
            workingProjects.name,
            dra.name,
          ].join('/');

          targets.push({ id: dra.id, name: dra.name, path: fullPath });
        }
      }
    }
  }

  return targets;
}

/**
 * Execute or simulate deletion of the located *.dra folders.
 * Uses the Google Drive batch API to process up to 100 files per request.
 */
export async function processDraFolders(
  auth: OAuth2Client,
  targets: DeleteTarget[],
  dryRun: boolean,
  permanent: boolean = false
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0;
  let failed = 0;

  if (dryRun) {
    for (const target of targets) {
      console.log(`  [DRY RUN] Would ${permanent ? 'permanently delete' : 'trash'}: ${target.path}`);
      deleted++;
    }
    return { deleted, failed };
  }

  // Build a lookup from fileId → target for logging
  const targetById = new Map(targets.map((t) => [t.id, t]));
  const fileIds = targets.map((t) => t.id);

  const verb = permanent ? 'permanently delete' : 'trash';
  const totalBatches = Math.ceil(fileIds.length / 100);
  console.log(`  Sending ${totalBatches} batch request(s) to ${verb} ${fileIds.length} file(s)...\n`);

  const results: BatchItemResult[] = permanent
    ? await batchDeleteFiles(auth, fileIds)
    : await batchTrashFiles(auth, fileIds);

  for (const result of results) {
    const target = targetById.get(result.fileId);
    const label = target?.path ?? result.fileId;

    if (result.ok) {
      console.log(permanent
        ? `  ✅ Permanently deleted: ${label}`
        : `  🗑️  Trashed: ${label}`);
      deleted++;
    } else {
      let hint = '';
      if (result.status === 403) {
        hint = '\n     Hint: 403 Forbidden — the service account may lack the required role, or a content restriction is preventing the operation.';
      } else if (result.status === 404) {
        hint = permanent
          ? '\n     Hint: 404 on files.delete in shared drives means the service account needs Manager (Organizer) role — Content Manager is not sufficient for permanent deletion. Try running without --permanent.'
          : '\n     Hint: 404 Not Found — the file may have already been deleted, or the drive ID is wrong.';
      }
      console.error(`  ❌ Failed: ${label}\n     Reason: ${result.error ?? `HTTP ${result.status}`}${hint}`);
      failed++;
    }
  }

  return { deleted, failed };
}
