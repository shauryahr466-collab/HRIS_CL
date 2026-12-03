# Testing report

Date: 24 November 2026 · Build: 1.0.0 · Environment: Node.js 26.13.1 (development), SQLite via `node:sqlite`

## Automated tests — `npm test`

24 tests, 24 passed, 0 failed. Each run uses a disposable `DATA_DIR`, so production data is never touched.

| Area | Tests | Result |
|---|---|---|
| Raw punch storage | first insert stores all; re-insert skips all; same punch via another source/device is a duplicate | pass |
| Attendance engine | full day (first IN/last OUT), late beyond 15-min grace, early-out with 0 grace, missing OUT flagged, night shift across midnight, recalculation does not duplicate rows | pass |
| Approval workflow | Draft → Supervisor → HOD → HR → Finalized; finalized rows locked against recalculation; reopen requires reason and is audited | pass |
| Excel import | employee master import, repeat import (no duplicate/overwrite), explicit update with audit, company bio format (`Department / Name / No. / Date/Time`, 12-hour), repeat bio import adds nothing | pass |
| Permissions | viewer can read but not edit; disabled module blocks non-admin; supervisor data scope clause | pass |
| Backup/restore | verified manual backup; restore returns to backup state, keeps safety copy, audits; failed device sync does not advance checkpoint or store punches | pass |
| Audit | critical actions present (`sync_failed`, `restore`, `reopen`, `import`) | pass |

Run: `npm test`.

## Static checks and build

| Check | Command | Result |
|---|---|---|
| Server typecheck | `npx tsc -p server/tsconfig.json --noEmit` | pass |
| Client typecheck | `npx tsc -p client/tsconfig.json --noEmit` | pass |
| Production build | `npx vite build` (56 modules, 359 KB JS / 19 KB CSS) | pass |

## Manual API smoke test (live server)

- `GET /api/health` → 200 `{status:"ok", integrity:"ok"}` without a session; other `/api/*` without a session → 401.
- Login `admin` → 200 with permissions and enabled modules; forced password change flag true.
- `GET /api/dashboard` → cards, last sync and device list.
- `GET /api/attendance/recon?date=…` → rows with status, shift, punches, workflow stage.
- `GET /api/attendance/codes` → company codes (P, PWO, PPH, …).
- `GET /api/muster?year=2026&month=11` → per-day codes and paid factors.
- `GET /api/muster/export?format=xlsx|pdf` → 200, 18.8 KB / 33.3 KB files.
- Viewer role: `POST /api/leaves` → 403; `GET /api/reports/daily_detail` → 200.
- Demo seed: 49 employees, 6,864 raw punches, 4,428 attendance rows, 4 devices (3 real placeholders disabled + simulator).

## Demo dataset verification

- Initial simulator sync inserted 6,848 punches; a second sync through the same overlap window inserted
  0 duplicates (16 new punches were genuinely new events generated in the interim).
- Re-importing the same Excel file inserts 0 punches and skips all rows (covered by automated test).
- Night shift produced one attendance row on the shift start date with two punches and full hours.
- Finalized day rejected recalculation and kept its original OUT time.

## Not verified in this environment

- **Real ZKTeco terminals** — the three plant devices are placeholders; pull/ADMS code paths could not be
  executed against hardware. Exact model/firmware must be confirmed on site (see ZKTECO_INTEGRATION.md).
- **Windows `.bat` scripts** — written for Windows but not executed here (Linux sandbox). They contain no
  destructive operations beyond stopping the server process on port 3000.
- **Real-time through the cloud preview proxy** — `/ws` connects and returns a `connected` frame when tested
  directly against the Node server; the `*.style.dev` preview edge rejects the WebSocket upgrade with its own 401,
  so live push was not observed through that proxy. On the plant LAN clients connect directly.
- **Print/PDF visual layout** — Excel/PDF exports were verified as valid, non-empty files, but print preview and
  signature alignment were not inspected on Windows.
- **Forms beyond the listed flows** — employee/device create-edit dialogs, roster bulk assignment and calendar
  pickers were rendered but not submitted from the browser (their APIs were exercised over HTTP).
- **Load/performance** — no multi-client load test; expected usage (tens of concurrent users, hundreds of
  thousands of punches) is within SQLite/WAL capacity, but this was not benchmarked on plant hardware.
- **Bikram Sambat display** — conversion uses `nepali-date-converter`; month boundary alignment across
  BS years was not exhaustively compared with the company's existing BS calendar.

## Live UI walkthrough (24 November 2026)

The built application was served by `dist-server` and driven in a real browser against the live database.

| Screen | Observed |
|---|---|
| Login + forced password change | Temporary-password modal blocks the app; wrong current password rejected; change succeeds and clears the flag |
| Dashboard | Cards and device status populated (49 employees, 6,892 punches, 4 devices) |
| Employees | 25 rows on page 1; detail drawer loads |
| Biometric | 50 punch rows on page 1; TEST MODE simulator labelled |
| Processing | Loads shift/code data and processing controls |
| Reconciliation | 34 rows; approve/finalize/reopen controls present |
| Muster | 49 employee rows × 30 day columns, BS month heading (Kartik 2083) |
| Late/Early | Filters and table render |
| Import/Export | Three import type cards, wizard steps, templates/history tabs |
| Reports | Catalogue + 34 data rows; Excel/PDF buttons |
| Leaves | 3 rows under “All”; create + approve verified over the API |
| Force attendance | 3 rows under “All”; create + approve verified over the API |
| Users & Roles | 7 users, 19-module permission matrix, module toggles |
| Audit | 50 rows, detail modal, Excel export downloads |
| Backup | 2 backups listed, integrity OK, create + restore executed |
| System Configuration | Late-in grace = 15, Early-out grace = 0, editable and saved with a round-trip |
| Devices | 4 devices: 3 real ZKTeco terminals disabled, 1 simulator marked TEST MODE |

Every route rendered with populated content, no error boundary and no page-level console error.

## Defects found and fixed during live verification

1. **The built front-end was never served.** `CLIENT_DIST` used `../../dist`, which is correct from `server/src` but resolves outside the project from the compiled `dist-server`, so `/` returned a plain-text API banner and every page was blank. `config.ts` now resolves the client folder from `CLIENT_DIST`, the working directory and file-relative candidates, choosing the first containing `index.html`.
2. **`GET /api/audit/export` was shadowed** by `GET /api/audit/:id`, so the Audit page's Excel export returned a not-found/validation error. The export route is now registered before the parameterised detail route.
3. **Verification collision only (not an application defect):** the live walkthrough re-created leave/force-attendance rows with the same employee and dates and correctly received the overlap-rejection message; the script now uses distinct dates.

## Known limitations

- One server process only (by design). SQLite is single-writer; writes are short transactions and reads
  run concurrently under WAL.
- Restore requires all clients to refresh.
- The simulator must never be enabled in production; it is labelled TEST MODE and ships disabled in the
  seeded demo only.

## Isolated proofs of duplicate prevention and HR-Excel round trip (2 December 2026)

Two commands re-prove the plant's go-live guarantees on the current code, at any time, without the demo
accounts and without writing to the plant's database.

| Command | Script | Proves |
|---|---|---|
| `npm run verify:dup-sync` | `scripts/verify-duplicate-sync.mjs` | Real ADMS/PUSH payloads (`POST /iclock/cdata?table=ATTLOG`): first send stores 3 punches; identical replay adds 0 (push log 0 inserted / 3 skipped); a mixed payload adds only the 2 new punches; all earlier rows stay byte-identical. Negative control: after rebuilding `raw_punches` without `UNIQUE(fingerprint)`, the same replay inserts 3 duplicates (5 → 8). |
| `npm run verify:excel` | `scripts/verify-excel-templates.mjs` | `tbl_Master` and `Bio` (Department \| Name \| No. \| Date/Time) workbooks import through the mapping templates stored in SQLite; identical re-uploads are detected as duplicate files and insert nothing; the app's own raw-punch export (title block above the table) re-imports with 0 inserted / 2 skipped, which also proves the header row is found below the banner; a shift saved with no grace inherits `default_grace_late` (09:10 punch not late at 15, 10 minutes late at 0); “Download original file” returns the stored upload with an identical SHA-256 and HR's sheet/headers/date format. Negative control: replacing the stored upload makes the download mismatch (then the original is restored). |

Both scripts start the built server against a fresh `DATA_DIR`/database under the OS temp folder
(`scripts/verify-isolated.mjs` provides the snapshot helpers and the table rebuild). `verify:dup-sync` uses no
login; `verify:excel` signs in as the throw-away database's own freshly seeded `admin` (password supplied by the
script's `INITIAL_ADMIN_PASSWORD`), so neither depends on the deactivated `hr`/`supervisor`/… demo accounts.
Each run reads the live database read-only and prints its punch / attendance / import-batch counts and
`integrity_check` before and after; the check fails if they differ.

Observed on this code: `verify:dup-sync` 6/6 passed, `verify:excel` 11/11 passed, live database
7,740 punches / 5,000 attendance rows / 38 import batches with `integrity_check ok` before and after both runs.

Live ZKTeco integration is still unverified: the exact model and firmware of every terminal (and its ADMS/PUSH
version when it pushes) must be read from the device and entered on **ZKTeco Devices** before a physical
terminal can be validated.
