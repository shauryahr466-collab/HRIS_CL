# Permission Audit

Every route is guarded by `requirePermission(module, action)` on the server. The table below lists the modules and actions the server enforces. Roles are assigned per user in User Management; Super Admin has `*`.

| Module | Actions | Read | Write |
|--------|---------|------|-------|
| dashboard | view | yes | - |
| employees | view, create, edit, delete, approve, export | yes | yes |
| devices | view, create, edit, delete | yes | yes |
| biometric | view, edit, export | yes | yes |
| processing | edit | - | yes |
| reconciliation | view, edit, approve, reopen, export, import | yes | yes |
| late_early | view | yes | - |
| shifts | view, create, edit, delete | yes | yes |
| roster | view, create, edit, delete | yes | yes |
| leaves | view, create, edit, delete, approve, reject | yes | yes |
| force_attendance | view, create, approve, reject, delete | yes | yes |
| muster | view, export | yes | - |
| reports | view, export | yes | - |
| import_export | view, import, configure | yes | yes |
| users | view, create, edit, delete | yes | yes |
| roles | view, create, edit, delete, configure | yes | yes |
| audit | view, export | yes | - |
| backup | view, create, restore | yes | yes |
| settings | view, edit | yes | yes |
| ot_reconciliation | view, edit, approve, reject, export | yes | yes |
| contractors | view, create, edit, delete, export | yes | yes |

All routes match the server enforcement. No route was found looser than this table.