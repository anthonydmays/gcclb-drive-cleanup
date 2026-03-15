#!/usr/bin/env tsx

import { Command, InvalidArgumentError } from 'commander';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { getAuthClient } from './auth.js';
import { getDriveClient } from './drive.js';
import { findDraFolders, processDraFolders } from './scanner.js';
import type { Config, PeriodFilter } from './types.js';

dotenv.config();

// ── Period parsing ────────────────────────────────────────────────────────────

/**
 * Parse a period string into a PeriodFilter.
 * Accepts "YYYY" or "YYYY-MM".
 */
function parsePeriod(value: string): PeriodFilter {
  const yearOnly = value.match(/^(\d{4})$/);
  if (yearOnly) {
    return { year: parseInt(yearOnly[1], 10) };
  }

  const yearMonth = value.match(/^(\d{4})-(\d{2})$/);
  if (yearMonth) {
    const month = parseInt(yearMonth[2], 10);
    if (month < 1 || month > 12) {
      throw new InvalidArgumentError(`Month must be 01–12, got: ${yearMonth[2]}`);
    }
    return { year: parseInt(yearMonth[1], 10), month };
  }

  throw new InvalidArgumentError(
    `Invalid period "${value}". Expected "YYYY" or "YYYY-MM" (e.g. "2025" or "2025-03").`
  );
}

// ── CLI definition ────────────────────────────────────────────────────────────

const program = new Command();

program
  .name('drive-cleanup')
  .description(
    'Locate and optionally delete DaVinci Resolve Project Archive (*.dra) folders\n' +
    'from a Google Drive shared drive. Runs in DRY RUN mode by default.\n\n' +
    'Folder layout expected under the configured parent:\n' +
    '  YYYY / MM-MonthName / YYMMDD-ServiceType-Keyword / 03-Working Projects / *.dra'
  )
  .requiredOption(
    '-p, --period <value...>',
    'Year or year+month to target. Repeatable.\n' +
    '  Examples: --period 2025   --period 2025-03   --period 2024 2025-06'
  )
  .option(
    '--execute',
    'Actually delete the located folders (omit this flag for a safe dry run)',
    false
  )
  .option(
    '--permanent',
    'Permanently delete instead of moving to trash (requires Manager role on the shared drive)',
    false
  )
  .option(
    '--folder-id <id>',
    'Override the parent folder ID (defaults to PARENT_FOLDER_ID env var)'
  )
  .option(
    '--credentials <path>',
    'Override the service account JSON path (defaults to GOOGLE_CREDENTIALS_PATH env var)'
  )
  .addHelpText(
    'after',
    `
Examples:
  # Dry run — show what would be trashed in all of 2025
  pnpm start -- --period 2025

  # Dry run — show what would be trashed in March 2026
  pnpm start -- --period 2026-03

  # Dry run — multiple periods at once
  pnpm start -- --period 2024-11 2024-12 2025

  # Move to trash (Content Manager role is sufficient)
  pnpm start -- --period 2025-03 --execute

  # Permanently delete (requires Manager role on the shared drive)
  pnpm start -- --period 2025-03 --execute --permanent
`
  );

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // pnpm appends an extra '--' when using `pnpm start -- <args>`.
  // Strip it so Commander can parse the flags correctly.
  const argv = process.argv[2] === '--'
    ? [...process.argv.slice(0, 2), ...process.argv.slice(3)]
    : process.argv;

  program.parse(argv);
  const opts = program.opts<{
    period: string[];
    execute: boolean;
    permanent: boolean;
    folderId?: string;
    credentials?: string;
  }>();

  const parentFolderId = opts.folderId ?? process.env.PARENT_FOLDER_ID ?? '';
  const credentialsPath = opts.credentials
    ? path.resolve(opts.credentials)
    : path.resolve(process.env.GOOGLE_CREDENTIALS_PATH ?? 'credentials.json');
  const dryRun = !opts.execute;

  // Validate required config
  if (!parentFolderId) {
    console.error(
      'Error: Parent folder ID is required. Set PARENT_FOLDER_ID in .env or pass --folder-id.'
    );
    process.exit(1);
  }

  // Parse all period arguments
  let periods: PeriodFilter[];
  try {
    periods = opts.period.map(parsePeriod);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const config: Config = { parentFolderId, credentialsPath, dryRun, periods };

  // ── Summary header ──────────────────────────────────────────────────────────
  const periodLabels = periods.map((p) =>
    p.month !== undefined
      ? `${p.year}-${String(p.month).padStart(2, '0')}`
      : String(p.year)
  );

  console.log('');
  console.log('╔══════════════════════════════════════════╗');
  console.log('║       GCCLB Drive Cleanup Tool           ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log(`  Mode        : ${dryRun ? '🔍 DRY RUN (no files will be affected)' : opts.permanent ? '⚠️  EXECUTE + PERMANENT (files will be permanently deleted)' : '🗑️  EXECUTE (files will be moved to trash)'}`);
  console.log(`  Period(s)   : ${periodLabels.join(', ')}`);
  console.log(`  Parent ID   : ${parentFolderId}`);
  console.log(`  Credentials : ${credentialsPath}`);
  console.log('');

  if (!dryRun && opts.permanent) {
    console.log('⚠️  WARNING: --permanent requires Manager role. Files will be permanently deleted (no trash).');
    console.log('');
  } else if (!dryRun) {
    console.log('ℹ️  Files will be moved to shared drive trash (auto-purged after 30 days).');
    console.log('');
  }

  // ── Auth & Drive client ─────────────────────────────────────────────────────
  let auth: Awaited<ReturnType<typeof getAuthClient>>;
  try {
    auth = await getAuthClient(credentialsPath);
  } catch (err) {
    console.error('Authentication failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const drive = getDriveClient(auth);

  // ── Scan ────────────────────────────────────────────────────────────────────
  console.log('Scanning for *.dra folders...\n');

  let targets: Awaited<ReturnType<typeof findDraFolders>>;
  try {
    targets = await findDraFolders(drive, config);
  } catch (err) {
    console.error('Scan failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  if (targets.length === 0) {
    console.log('\nNo *.dra folders found matching the specified period(s).');
    return;
  }

  const action = dryRun ? 'review' : opts.permanent ? 'permanently delete' : 'trash';
  console.log(`\nFound ${targets.length} *.dra folder(s) to ${action}:\n`);
  targets.forEach((t, i) => console.log(`  ${i + 1}. ${t.path}`));
  console.log('');

  // ── Delete / dry-run ────────────────────────────────────────────────────────
  const { deleted, failed } = await processDraFolders(auth, targets, dryRun, opts.permanent);

  // ── Summary ─────────────────────────────────────────────────────────────────
  console.log('');
  console.log('─────────────────────────────────────────────');
  if (dryRun) {
    console.log(`  DRY RUN complete. ${deleted} folder(s) would be ${opts.permanent ? 'permanently deleted' : 'trashed'}.`);
    console.log('  Re-run with --execute to perform the actual operation.');
  } else {
    const verb = opts.permanent ? 'permanently deleted' : 'trashed';
    console.log(`  Done. ${deleted} ${verb}, ${failed} failed.`);
  }
  console.log('─────────────────────────────────────────────');
  console.log('');

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
