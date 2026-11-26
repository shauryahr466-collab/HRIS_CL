#!/usr/bin/env node
/**
 * Proves the built-in Excel templates on a running server.
 *
 *   node scripts/verify-excel-templates.mjs [baseUrl]
 *
 * Imports each company layout through the real API using the stored template
 * mapping, re-uploads the same file (must insert nothing), then uploads a file
 * with one extra timestamp (must insert only that row). Prints every observed
 * count and the import_batches row id for each run.
 */
import ExcelJS from 'exceljs';

const base = (process.argv[2] || 'http://127.0.0.1:3000').replace(/\/$/, '');
const username = process.env.VERIFY_USER || 'hr';
const password = process.env.VERIFY_PASS || 'Demo@12345';
let cookie = '';

async function api(method, path, body, isForm) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body && !isForm) headers['content-type'] = 'application/json';
  const res = await fetch(base + '/api' + path, {
    method,
    headers,
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data)}`);
  return data;
}

function check(cond, label, detail) {
  if (!cond) throw new Error(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
}

async function workbook(sheetName, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function upload(fileName, kind, buffer) {
  const fd = new FormData();
  fd.append('file', new Blob([buffer]), fileName);
  fd.append('kind', kind);
  return api('POST', '/import/preview', fd, true);
}

/** Company bio export stamp: 11/15/2026 11:37:19 AM */
function usTime(date, hours, minutes, seconds) {
  const d = `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}/${date.getFullYear()}`;
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const p = (n) => String(n).padStart(2, '0');
  return `${d} ${p(hours % 12 || 12)}:${p(minutes)}:${p(seconds)} ${ampm}`;
}

async function commit(preview, template, fileName, policy = 'update') {
  const res = await api('POST', '/import/commit', {
    fileHash: preview.fileHash,
    kind: template.kind,
    mapping: JSON.parse(template.mapping_json),
    templateId: template.id,
    policy,
    fileName,
  });
  console.log(`  batch #${res.batchId}: inserted=${res.inserted} updated=${res.updated} skipped=${res.skipped} rejected=${res.rejected}`);
  return res;
}

await api('POST', '/auth/login', { username, password });

console.log('\n[1] Seeded templates via /api/import/templates');
const { rows: templates } = await api('GET', '/import/templates');
for (const t of templates) console.log(`  #${t.id}  ${t.kind.padEnd(9)} ${t.name}  ${t.mapping_json}`);
const bioTemplate = templates.find((t) => t.name.startsWith('Bio export'));
const masterTemplate = templates.find((t) => t.name.startsWith('Analysis workbook - tbl_Master'));
check(bioTemplate, 'bio export template present', bioTemplate && `#${bioTemplate.id}`);
check(masterTemplate, 'tbl_Master template present', masterTemplate && `#${masterTemplate.id}`);

console.log('\n[2] Bio export layout (Department | Name | No. | Date/Time) as punches');
const employees = (await api('GET', '/employees?pageSize=100')).rows;
const emp = employees.find((e) => e.biometric_id);
check(!!emp, 'employee with biometric id available', `${emp.emp_code} / ${emp.biometric_id}`);
const now = new Date();
const day = new Date(Date.now() + 30 * 86400000); // future date keeps the demo data readable
const stamp = (hours, minuteOffset) => usTime(day, hours, (now.getMinutes() + minuteOffset) % 60, now.getSeconds());
const department = emp.department ?? 'Production';
const bioRows = [
  ['Department', 'Name', 'No.', 'Date/Time'],
  [department, emp.name, emp.biometric_id, stamp(8, 0)],
  [department, emp.name, emp.biometric_id, stamp(17, 7)],
];

const bioFile = `bio-export-${day.toISOString().slice(0, 10)}.xlsx`;
const bioBuf = await workbook('Bio Kartik', bioRows);
const p1 = await upload(bioFile, 'punches', bioBuf);
check(p1.ready === 2 && p1.rejected === 0, 'preview reads both rows', `ready=${p1.ready} rejected=${p1.rejected}`);
check(p1.mapping.biometricId === 2 && p1.mapping.punchDateTime === 3, 'autoMap finds No. and Date/Time', JSON.stringify(p1.mapping));
const c1 = await commit(p1, bioTemplate, bioFile);
check(c1.inserted === 2, 'first bio import inserts both new punches');

const p2 = await upload(bioFile, 'punches', bioBuf);
check(p2.duplicateFile === true, 'identical re-upload detected as duplicate file', `previous batch #${p2.previousImport?.id}`);
const c2 = await commit(p2, bioTemplate, bioFile);
check(c2.inserted === 0 && c2.skipped === 2, 'identical re-upload inserts zero punches');

const modifiedFile = `bio-export-${day.toISOString().slice(0, 10)}-plus.xlsx`;
const modifiedBuf = await workbook('Bio Kartik', [...bioRows, [department, emp.name, emp.biometric_id, stamp(21, 13)]]);
const p3 = await upload(modifiedFile, 'punches', modifiedBuf);
const c3 = await commit(p3, bioTemplate, modifiedFile);
check(c3.inserted === 1 && c3.skipped === 2, 'modified file inserts only the new timestamp');

console.log('\n[3] Analysis workbook tbl_Master layout as employees');
const masterFile = 'analysis-tbl_Master.xlsx';
const masterBuf = await workbook('tbl_Master', [
  ['Emp ID', 'Name', 'Department', 'Shift', 'Biometric ID'],
  ['TPL-EMP-01', 'Template Verified Employee', 'Production', 'DAY', '9501'],
]);
const p4 = await upload(masterFile, 'employees', masterBuf);
check(p4.ready === 1 && p4.rejected === 0, 'preview reads the master row');
check(
  p4.mapping.empCode === 0 && p4.mapping.name === 1 && p4.mapping.department === 2 && p4.mapping.shift === 3 && p4.mapping.biometricId === 4,
  'autoMap follows the master column order',
  JSON.stringify(p4.mapping),
);
check(p4.mapping.hod === null, 'Department column is not mistaken for HOD', `hod=${p4.mapping.hod}`);
const c4 = await commit(p4, masterTemplate, masterFile);
check(c4.inserted + c4.updated === 1 && c4.rejected === 0, 'tbl_Master row imported');

const p5 = await upload(masterFile, 'employees', masterBuf);
check(p5.duplicateFile === true, 'identical tbl_Master re-upload detected as duplicate file');
const c5 = await commit(p5, masterTemplate, masterFile, 'skip_existing');
check(c5.inserted === 0, 'identical tbl_Master re-upload inserts zero employees');

console.log('\n[4] Import batch records and stored files');
const { rows: batches } = await api('GET', '/import/batches?pageSize=6');
for (const b of batches) console.log(`  #${b.id} ${b.kind.padEnd(9)} ${b.status.padEnd(10)} in=${b.inserted} sk=${b.skipped} ${b.file_name}`);
const { batch } = await api('GET', `/import/batches/${c1.batchId}`);
check(!!batch.stored_path, 'stored source file recorded', batch.stored_path);
check(
  JSON.stringify(batch.mapping_json && JSON.parse(batch.mapping_json)) === JSON.stringify(JSON.parse(bioTemplate.mapping_json)),
  'batch stored the template mapping',
  batch.mapping_json,
);
check(batch.template_id === bioTemplate.id, 'batch references template id', `template_id=${batch.template_id}`);

console.log('\nAll template checks passed.');
