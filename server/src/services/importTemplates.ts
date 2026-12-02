import { all, get, run } from '../db';
import { BUILTIN_IMPORT_TEMPLATES } from '../db/seed';

/**
 * Saved Excel column-mapping templates.
 *
 * These live in the same SQLite database as every other record: the plant keeps
 * exactly one backend and one database, and the import/export screens must keep
 * working on a LAN server with no external service or internet access.
 */
export interface ImportTemplateRow {
  id: number;
  name: string;
  kind: string;
  mapping_json: string;
  created_at: string;
}

const SELECT_COLUMNS = 'id, name, kind, mapping_json, created_at';

/**
 * Saved templates, by name. The three built-in company layouts are inserted the
 * first time a fresh database is read, so the ready-made mappings stay available.
 * Inserting by name never overwrites a template HR has edited.
 */
export async function listImportTemplates(): Promise<ImportTemplateRow[]> {
  const rows = all<ImportTemplateRow>(`SELECT ${SELECT_COLUMNS} FROM import_templates ORDER BY name`);
  if (rows.length) return rows;

  for (const template of BUILTIN_IMPORT_TEMPLATES) {
    run(
      `INSERT OR IGNORE INTO import_templates (name, kind, mapping_json) VALUES (?, ?, ?)`,
      template.name,
      template.kind,
      JSON.stringify(template.mapping),
    );
  }
  return all<ImportTemplateRow>(`SELECT ${SELECT_COLUMNS} FROM import_templates ORDER BY name`);
}

/** Creates a template, or updates the existing one with the same name (any case). */
export async function saveImportTemplate(input: {
  name: string;
  kind: string;
  mapping: Record<string, number | null>;
  userId?: number;
}): Promise<{ id: number; created: boolean }> {
  const mappingJson = JSON.stringify(input.mapping);
  const existing = get<{ id: number }>('SELECT id FROM import_templates WHERE lower(name) = lower(?)', input.name);

  if (existing) {
    run(
      `UPDATE import_templates SET kind = ?, mapping_json = ?, updated_at = datetime('now') WHERE id = ?`,
      input.kind,
      mappingJson,
      existing.id,
    );
    return { id: existing.id, created: false };
  }

  const inserted = run(
    'INSERT INTO import_templates (name, kind, mapping_json, created_by) VALUES (?, ?, ?, ?)',
    input.name,
    input.kind,
    mappingJson,
    input.userId ?? null,
  );
  return { id: Number(inserted.lastInsertRowid), created: true };
}

/** Deletes a template and returns the removed record (null when it does not exist). */
export async function deleteImportTemplate(id: number): Promise<Omit<ImportTemplateRow, 'created_at'> | null> {
  const row = get<Omit<ImportTemplateRow, 'created_at'>>(
    'SELECT id, name, kind, mapping_json FROM import_templates WHERE id = ?',
    id,
  );
  if (!row) return null;
  run('DELETE FROM import_templates WHERE id = ?', id);
  return row;
}
