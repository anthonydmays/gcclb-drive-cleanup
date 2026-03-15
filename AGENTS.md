# AGENTS.md — Guidance for AI Coding Agents

## Project Overview

This is a TypeScript CLI tool that scans and cleans up DaVinci Resolve Project Archive (`.dra`) folders from a Google Drive shared drive. It targets a specific folder hierarchy organized by year/month and uses the Google Drive batch API for efficient bulk operations.

## Tech Stack

- **Runtime**: Node.js (v18+), executed via `tsx`
- **Language**: TypeScript (strict mode)
- **Package Manager**: pnpm
- **Key Dependencies**: `googleapis`, `google-auth-library`, `commander`, `dotenv`

## Build & Run

```bash
pnpm install          # Install dependencies
pnpm start -- <args>  # Run the CLI (tsx, no build step needed)
npx tsc --noEmit      # Type-check only (no compiled output used at runtime)
```

There are no tests yet. After making changes, always run `npx tsc --noEmit` to verify the project type-checks.

## Code Conventions

- Source files live in `src/`. The entry point is `src/index.ts`.
- Imports use `.js` extensions (required by the module resolution strategy with tsx).
- Shared types go in `src/types.ts`.
- Keep functions focused: `auth.ts` handles authentication, `drive.ts` handles Drive API calls, `scanner.ts` handles tree traversal and orchestration.
- Prefer `const` over `let`. Use strict TypeScript — no `any` unless absolutely necessary.
- Only add comments when the code is non-obvious. Avoid redundant comments.

## Architecture Notes

- **Batch API**: Deletions (trash or permanent) use the Google Drive batch endpoint (`multipart/mixed`), sending up to 100 operations per HTTP request. The batch helpers are in `drive.ts` (`batchTrashFiles`, `batchDeleteFiles`).
- **Dry run by default**: The CLI defaults to a safe dry-run mode. The `--execute` flag is required to actually modify files.
- **Shared drive support**: All Drive API calls include `supportsAllDrives: true`. The `includeItemsFromAllDrives` param is only used on `files.list` calls — do not add it to mutation calls or they will fail with 404.

## Sensitive Files

- `credentials.json` and `.env` contain secrets and must never be committed.
- These are listed in `.gitignore`.
