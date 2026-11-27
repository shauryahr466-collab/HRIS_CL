# Code Review — Attendance, Muster Roll & HR System

Date: 2026-11-27
Branch: `freebuff/4d9271c5222299898affc030`

## Scope and method

Reviewed the server authentication/session layer, HTTP middleware, backup and
restore flow, biometric sync and ADMS push path, report/export services, and the
client shell plus the request/approval screens. Ran the build, the automated
acceptance suite, and live API checks against the demo database.

This is a risk-focused review, not a line-by-line audit of every route. Items
that were safe and cheap to repair were fixed in this change; larger changes are
listed as recommendations so they can be planned and tested properly.

## Fixed in this change

| # | Severity | Area | Finding | Fix |
|---|----------|------|---------|-----|
| 1 | High (LAN) | Login rate limit | `app.set('trust proxy', true)` made Express trust any `X-Forwarded-For`, so a client on the LAN could rotate a spoofed header and bypass the per-IP login throttle. | Forwarded headers are now trusted only when `TRUST_PROXY` is set explicitly (for a reverse proxy). Direct LAN clients are identified by their socket address. |
| 2 | Medium | Server runtime | `uncaughtException` only logged and kept serving requests from a runtime in an unknown state. | It now logs and shuts down with exit code 1; `scripts/serve.mjs` restarts the backend. `unhandledRejection` is still logged for diagnosis. |
| 3 | Medium | Date defaults and timezone | `today()` in `client/src/api.ts` used `toISOString()`, so before 05:45 Nepal time the app defaulted to the previous date. `Processing.addDays` and the Biometric default dates had the same bug. Separately, SQLite `datetime('now')` stores UTC but request/approval/log timestamps were shown and exported as-is, 5h45m early, and an evening timestamp mapped to the previous BS day. | Defaults use the local calendar date. Timestamps are converted from UTC to Nepal time (UTC+05:45) in the API/export presentation and in the UI, including the BS date after conversion; `TIMEZONE_OFFSET_MINUTES` overrides the offset. |
| 4 | Medium | Audit export | `/api/audit/export` accepted arbitrary strings as `from`/`to`; a bad value silently produced an empty or misleading file. | Dates are validated with `isDateString`, `from <= to` is enforced, and the workbook now carries an AD/BS period. |
| 5 | Low | Login throttling | The failed-attempt map was never pruned and grew for the life of the process. | Expired entries are removed once the map exceeds 2000 keys. |
| 6 | Low | Muster UI | The muster footer used `key={Math.random()}`, remounting every footer cell on each render and causing visible churn on large rolls. | Stable index keys. |
| 7 | Low | Excel/PDF output | Reports used plain, borderless tables with no totals band, no page headers and no signed copy area, so management packs looked unfinished. | New export engine: navy title band, bordered cells, zebra rows, status colours, bold totals, auto-filter, frozen header, A4 print setup with page numbering, BS dates, and signature boxes in PDF. |
| 8 | Low | Multi-sheet support | The export engine could only build one sheet, which blocks the planned 40+ sheet central HR pack. | `multiSheetWorkbook()` builds any number of styled, uniquely named sheets in one file. |
| 9 | Low | BS month selection | Reports and muster could only be selected by Gregorian month, so a Nepali month could not be reconciled as a unit. | Reports and muster accept a BS year/month, convert it to the exact AD window and label both calendars. |

## Open recommendations

Nothing below was changed in this pass; each needs a decision or a broader
change than a review fix should make unilaterally.

1. **Upgrade Multer 1.x (dependency risk).** `multer@1.4.5-lts.1` is deprecated
   and npm reports patched vulnerabilities in 2.x. The upload flow is central to
   Excel import. Plan an upgrade to Multer 2 with a regression run of the import
   tests before release.
2. **Device push endpoint trust.** `/iclock/*` intentionally has no browser
   session because terminals cannot log in, and `admsAttlog` auto-registers an
   unknown serial. That is reasonable on a trusted plant VLAN, but any host on
   that VLAN can push attendance for an arbitrary serial. If the network is not
   fully trusted, add an allowlist of registered serials/IPs or a shared device
   token. This needs an operator decision because it changes device setup.
3. **Business timezone setting.** The display conversion uses the fixed Nepal
offset (overridable with `TIMEZONE_OFFSET_MINUTES`). If the software is ever
used in another timezone, make this an editable System Configuration setting and
surface it to the client so both layers stay aligned.

4. **HTTP-only session cookie.** `secure: false` is correct for the current LAN
   HTTP deployment. If the app is ever exposed through a tunnel or the internet,
   terminate TLS and set `secure: true` and `sameSite: 'lax'`/`'strict'` together.
5. **Content-Security-Policy.** The app sets `nosniff`, `Referrer-Policy` and
   disables `X-XSS-Protection`, but has no CSP. A conservative policy is worth
   adding before any external exposure; it needs testing against the Vite bundle.
6. **Legacy device error text.** Some older rows still show `[object Object]` in
   `devices.last_error` (fixed in current code, which stores `err.message`).
   Running "Test connection" or a sync on those devices replaces the stale text.
7. **Backup housekeeping.** `backups.file_path` is trusted for download/delete
   because only `createBackup` writes it, but a defense-in-depth check that the
   resolved path stays inside `BACKUP_DIR` would make a future import/restore
   mistake harmless.
8. **Export row caps.** Report exports cap detail rows (5,000 by default,
   20,000 for attendance). For month-end packs that is adequate today; if the
   central HR workbook needs every punch for a year, stream or page the data
   instead of raising the cap silently.

## Checks run

- `npm run build` — exit 0 (server TypeScript + Vite production build).
- `npm test` — all tests pass, including new checks for BS month conversion,
  workbook styling/multi-sheet output, and PDF generation.
- Live API checks on the demo database: login, leaves/force attendance/recon
  approvals, BS-month reports, styled Excel and PDF downloads.

## Review limits

- No ZKTeco hardware was available, so pull-mode terminal communication and
  ADMS auto-registration were reviewed in code only.
- The browser UI was not clicked through; the build and API outputs were checked.
