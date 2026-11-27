# ZKTeco integration status

## Registered terminals (from the existing device list)

| Name | IP | Port | Product | Serial number | Log count | Users |
|---|---|---|---|---|---|---|
| Time Office 1 | 192.168.117.201 | 4370 | MB2000/ID | BRC7233360027 | 33155 | 209 |
| Time Office 2 | 192.168.117.200 | 4370 | MB2000/ID | BRC7233360063 | 50601 | 150 |
| ISTS Office | 192.168.13.103 | 4370 | MB2000 | MFP3241900135 | 68260 | 67 |

They are seeded as **disabled** placeholders with these addresses, so the real network layout is already
in the system. They are not reported as connected and no data is invented for them.

## What is implemented

- **Pull protocol** (`zkPull` adapter, `node-zklib`): connect over TCP 4370, test connection, read users
  and attendance, map device user id → `employees.biometric_id`, store raw punches with a deterministic
  fingerprint, keep an overlap window, advance the checkpoint only inside a successful transaction.
- **PUSH / ADMS** (`/iclock/*`): `cdata`, `getrequest`, `devicecmd`, `ping` heartbeat handling; unknown
  serial numbers are auto-registered **disabled** for administrator approval. No punch is trusted until
  the device is approved.
- **Sync service**: per-device interval, overlap, duplicate skipping, failure handling that never advances
  the checkpoint, per-device logs, audit entries, manual/test/sync-all actions.
- **Simulator**: clearly labelled TEST MODE, used only for demo data. It is never presented as a real
  device.

## Required before going live

The exact **model and firmware** of each terminal must be confirmed on site. The existing software shows
`MB2000/ID` and `MB2000`, but the firmware build, the enabled protocol (Pull SDK vs ADMS/Push) and the
Comm Key are not visible from the screenshots. Provide:

1. Device model and firmware version (device menu → Info / or the vendor tool).
2. Whether the terminal currently runs in **ADMS/Push** mode or is polled by the old software.
3. Comm Key (if not `0`), and whether the device allows a second concurrent TCP client.
4. Device user-id ↔ employee-code mapping export (the current `UserCount`/`Log Count` differ per device).
5. Whether the old attendance software will keep polling the same terminals. Two pollers on one device
   can cause missed punches and slow reads; the recommended end state is this system as the only poller.

With that information the adapter is verified (or switched to the vendor SDK / ADMS mode) and the
devices are enabled one at a time: Test → Sync → compare counts with the device's log count → enable
automatic sync.

## Why "Connected" is never faked

`connection_status` changes only after a real `testConnection`/heartbeat. A failed attempt sets
`failed`, records `last_error`, and leaves `last_sync_at` untouched. The dashboard shows the last
verified time, so an unreachable terminal is visible instead of silently appearing healthy.

## Automatic pull when someone signs in

Every successful sign-in (any role) refreshes the enabled terminals in the background through
`syncDevicesOnSignIn()` in `server/src/services/sync.ts`. The sign-in response is sent first, so an
unreachable or switched-off terminal can never delay or fail a login.

- One pull per terminal per `SIGNIN_SYNC_MIN_SECONDS` (default `60`; set `0` to pull on every sign-in).
Failed attempts count, so a switched-off terminal is retried at that interval rather than on every login.
- One background pull at a time, sequential across terminals, and never overlapping a manual sync or
the scheduler for the same device.
- Recorded in `device_sync_logs` with `trigger_type = 'login'`.
- Only records that are not already stored are inserted (unique fingerprint on employee + punch
timestamp), so a repeated pull of the same terminal adds nothing; new punches go straight to
attendance processing and open screens refresh over the realtime channel.
- PUSH/ADMS terminals are skipped: they deliver each punch to `/iclock/cdata` as it happens.

The reader is the open-source `node-zklib` client (https://github.com/caobo171/node-zklib, pinned in
`package.json`), which speaks the ZK binary protocol over TCP port 4370. The terminal's log download
has no server-side "since" parameter, so the server filters the returned log against its stored
checkpoint (last sync minus the overlap window) and skips anything already stored.

## Operational notes

- Punch overlap defaults to 120 minutes; new devices whose clocks may drift can use a longer window.
  Duplicates are skipped by fingerprint, so a large overlap is safe.
- Biometric IDs must be unique across the plant. Unmatched device users appear in **Biometric Data →
  Unmatched device users** and can be mapped to employees; existing punches are re-linked.
- Device clock drift directly affects late/early calculations. Check terminal time monthly.
- First sync can take several minutes on terminals with tens of thousands of logs; run it outside peak
  hours. Subsequent syncs only read the overlap window.
