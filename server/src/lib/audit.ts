import type { Request } from 'express';
import { run } from '../db';

export interface AuditEntry {
  module: string;
  action: string;
  recordType?: string;
  recordId?: string | number;
  before?: unknown;
  after?: unknown;
  remarks?: string;
}

/** Append-only activity trail. Never updated or deleted by normal application code. */
export function audit(reqOrUser: Request | { user?: Express.Request['user']; ip?: string } | null, entry: AuditEntry) {
  const user = reqOrUser && 'user' in reqOrUser ? reqOrUser.user : undefined;
  const ip = reqOrUser && 'ip' in reqOrUser ? reqOrUser.ip : undefined;
  run(
    `INSERT INTO audit_logs (user_id, username, module, action, record_type, record_id, before_json, after_json, remarks, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    user?.id ?? null,
    user?.username ?? 'system',
    entry.module,
    entry.action,
    entry.recordType ?? null,
    entry.recordId !== undefined ? String(entry.recordId) : null,
    entry.before === undefined ? null : JSON.stringify(entry.before).slice(0, 20000),
    entry.after === undefined ? null : JSON.stringify(entry.after).slice(0, 20000),
    entry.remarks ?? null,
    ip ?? null,
  );
}
