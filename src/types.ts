export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
}

export interface BatchItemResult {
  fileId: string;
  status: number;
  ok: boolean;
  error?: string;
}

export interface DeleteTarget {
  /** Human-readable path from the parent folder root */
  path: string;
  id: string;
  name: string;
}

/**
 * A parsed period filter.
 * - year only:      { year: 2025, month: undefined }
 * - year + month:   { year: 2025, month: 3 }
 */
export interface PeriodFilter {
  year: number;
  month?: number;
}

export interface Config {
  parentFolderId: string;
  credentialsPath: string;
  dryRun: boolean;
  periods: PeriodFilter[];
}
