# GCCLB Drive Cleanup

A TypeScript CLI tool that scans a Google Drive shared drive for **DaVinci Resolve Project Archive** folders (`*.dra`) and optionally deletes them — organized by year and month.

## Folder structure expected

```
<Parent Folder>
└── YYYY/
    └── MM-MonthName/               e.g. "03-March"
        └── YYMMDD-ServiceType-Keyword/   e.g. "260303-MorningService-Love"
            └── 03-Working Projects/
                └── *.dra           ← these folders are targeted for deletion
```

## Prerequisites

1. **Node.js** (v18+) and **pnpm**
2. A **Google Cloud service account** with access to your shared drive
   - Minimum role for dry run: **Viewer**
   - Minimum role for trash (default): **Content Manager** on the shared drive
   - Minimum role for permanent deletion (`--permanent`): **Manager** on the shared drive

## Setup

### 1. Install dependencies

```bash
pnpm install
```

### 2. Create a service account

1. Go to [Google Cloud Console](https://console.cloud.google.com)
2. Create a new project (or use an existing one)
3. Enable the **Google Drive API**
4. Go to **IAM & Admin → Service Accounts → Create Service Account**
5. Download the JSON key and save it (e.g. as `credentials.json` in this directory)
6. In Google Drive, share the parent folder (or the shared drive) with the service account email, granting **Content Manager** access

### 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env` with your values:

```env
PARENT_FOLDER_ID=your_folder_id_here
GOOGLE_CREDENTIALS_PATH=./credentials.json
```

The **Folder ID** is the long string at the end of your Google Drive URL:
`https://drive.google.com/drive/folders/`**`1aBcDeFgHiJkLmNoPqRsTuVwXyZ`**

## Usage

```bash
pnpm start -- [options]
```

### Options

| Flag | Description |
|------|-------------|
| `-p, --period <value...>` | **Required.** Year (`YYYY`) or year+month (`YYYY-MM`). Repeatable. |
| `--execute` | Actually remove the folders. **Omit for a safe dry run (default).** |
| `--permanent` | Permanently delete instead of trashing. **Requires Manager role.** |
| `--folder-id <id>` | Override `PARENT_FOLDER_ID` from `.env` |
| `--credentials <path>` | Override `GOOGLE_CREDENTIALS_PATH` from `.env` |

### Examples

```bash
# Dry run — preview all *.dra folders in 2025 (nothing is affected)
pnpm start -- --period 2025

# Dry run — preview March 2026 only
pnpm start -- --period 2026-03

# Dry run — multiple periods at once
pnpm start -- --period 2024-11 2024-12 2025

# Move to trash — March 2026 (Content Manager role is sufficient)
pnpm start -- --period 2026-03 --execute

# Move to trash — all of 2024
pnpm start -- --period 2024 --execute

# Permanently delete — requires Manager role on the shared drive
pnpm start -- --period 2024 --execute --permanent
```

> ℹ️ By default, `--execute` moves files to the shared drive trash (auto-purged after 30 days). Use `--permanent` for immediate permanent deletion (requires **Manager** role). Always do a dry run first.

## How It Works

The tool walks the Drive folder tree matching the expected layout, collects all `*.dra` folders for the specified period(s), then uses the **Google Drive batch API** (`multipart/mixed`) to process up to 100 files per HTTP request. This is significantly faster than issuing individual API calls for each folder.

## Project Structure

```
src/
├── index.ts      # CLI entry point (Commander.js)
├── auth.ts       # Google service account authentication
├── drive.ts      # Drive API helpers: listing, batch trash/delete
├── scanner.ts    # Folder tree traversal and deletion orchestration
└── types.ts      # Shared TypeScript interfaces
```

## Development

```bash
# Run with auto-reload on file changes
pnpm dev -- --period 2026-03

# Type-check without emitting
npx tsc --noEmit
```
