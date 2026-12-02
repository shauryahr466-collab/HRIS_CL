# LAN deployment and security

## One backend, one database

```
      Factory PCs ─┐
      Mines PCs ───┼──►  http://192.168.1.10:3000  ──►  Node backend  ──►  %PROGRAMDATA%\AttendanceSystem\data\attendance.db
      HR PCs ──────┤                                        │
      ISTS Office ─┘                                        └──►  ZKTeco terminals (192.168.117.200/.201, 192.168.13.103)
```

- Exactly one server process and one SQLite database exist for the whole plant.
- Clients use a browser; nothing is installed on client PCs and no client stores attendance data.
- There is **no offline client database**. If the server is down, clients cannot record or approve —
  this is intentional, so two conflicting datasets can never exist.
- Do not copy `attendance.db` to another PC and start a second server against it.
- Every record lives in that one file — attendance, raw biometric punches, employees, approvals and the saved
  Excel mapping templates. There is no external database: the server does not read `DATABASE_URL` or need any
  internet connection, so Excel import/export templates work on an isolated plant network.
- Do not put `DATA_DIR` on a network share or OneDrive-synced folder.

## Network requirements

| From | To | Port | Purpose |
|---|---|---|---|
| Client PCs | Server | 3000/TCP | Web application + real-time updates (`/ws`) |
| Server | ZKTeco terminals | 4370/TCP | Pull attendance |
| ZKTeco terminals (ADMS) | Server | 3000/TCP (`/iclock/*`) | Push attendance/heartbeat |

The server PC needs a static IP or a DNS record. Give users a bookmark, e.g. `http://attendance.local:3000`.

If the plant network is segmented (office VLAN vs factory VLAN), ask IT for routing between clients and
the server and between the server and the device VLANs. A reverse proxy is optional; if used, enable
WebSocket forwarding for `/ws`.

## Security model

- Passwords hashed with scrypt; sessions are httpOnly cookies (`sid`), stored server-side with expiry.
- Every API route checks authentication and a module+action permission **on the server**.
  The browser UI only hides what the server would refuse.
- Roles are fully custom; each role has module toggles, action permissions and a data scope
  (`all`, `own_department`, `own_team`).
- Disabling a module blocks its API for every non-Super-Admin role.
- The Super Admin role cannot be reduced and only a Super Admin can manage Super Admin users.
- Five failed logins for the same user/IP trigger a temporary lockout.
- Audit records are append-only: the API has no update/delete endpoint for audit rows, and users cannot
  turn auditing off.
- Historical raw punches are never deleted or edited. Corrections live in reconciliation records with a
  reason, user, timestamp and before/after values.
- Forced first-login password change; password reset ends existing sessions.

## Recommended hardening

1. Use a dedicated Windows account with a strong password for the server and restrict interactive logon.
2. Keep the server on a UPS; SQLite is crash-safe (WAL), but power loss during a restore is avoidable.
3. Limit port 3000 to the plant subnets in Windows Firewall.
4. If remote access is required, use a VPN — do not expose port 3000 directly to the internet.
5. Take backups to a separate physical disk and periodically copy one off the server.
6. Review the audit trail monthly, especially role/permission changes, reopenings and restores.

## Real-time updates

The server pushes dashboard/reconciliation changes over `ws://<server>:3000/ws`. Only the server
broadcasts; clients cannot inject events. If a proxy blocks WebSockets the UI still works, but other
users' changes appear only after a manual refresh.
