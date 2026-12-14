import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || 'server/test/fixtures/ists-kartik';
const workerFile = path.join(dir, 'worker_sheet.csv');
const musterFile = path.join(dir, 'muster.csv');

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    const cols = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { cols.push(cur); cur = ''; continue; }
      cur += ch;
    }
    cols.push(cur);
    rows.push(cols.map((c) => c.trim()));
  }
  const header = rows[0];
  return rows.slice(1).filter((r) => r.length === header.length && r.some((c) => c !== '')).map((r) => {
    const o = {};
    header.forEach((h, i) => { o[h] = r[i]; });
    return o;
  });
}

const codeValue = {
  P: 1, PPH: 1, 'P+OT': 1, PWO: 1, PH: 1, WO: 1, HD: 0.5, A: 0,
};

const workerRows = parseCsv(fs.readFileSync(workerFile, 'utf8'));
const musterRows = parseCsv(fs.readFileSync(musterFile, 'utf8'));

// 1. counts
const workers = workerRows.length;
const cells = musterRows.length;
const codeCounts = {};
for (const r of musterRows) codeCounts[r.code] = (codeCounts[r.code] || 0) + 1;

// 2. payable days per worker from muster
const oursByWorker = new Map();
for (const r of musterRows) {
  const key = r.emp_code;
  if (!oursByWorker.has(key)) oursByWorker.set(key, { name: r.name, days: 0 });
  oursByWorker.get(key).days += (codeValue[r.code] ?? 0);
}

const workerByCode = new Map();
for (const w of workerRows) workerByCode.set(w['Emp Code'], w);

const diffs = [];
let matchBefore = 0;
let totalOursBefore = 0;
let totalTheirs = 0;
for (const [code, info] of oursByWorker) {
  const w = workerByCode.get(code);
  if (!w) continue;
  const ours = info.days;
  const theirs = Number(w['Payble Days'] || 0);
  totalOursBefore += ours;
  totalTheirs += theirs;
  if (Math.abs(ours - theirs) < 0.001) matchBefore++;
  else diffs.push({ code, name: w.Name, dept: w.Department, ours, theirs, diff: ours - theirs });
}
diffs.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

// 3. fixed monthly for differing workers whose sheet value is a full month (30)
const fixedWorkers = diffs.filter((d) => d.theirs === 30).map((d) => d.code);
const oursByWorkerFixed = new Map(oursByWorker);
for (const code of fixedWorkers) {
  if (oursByWorkerFixed.has(code)) oursByWorkerFixed.get(code).days = 30;
}
let matchAfter = 0;
let totalOursAfter = 0;
const stillDiffer = [];
for (const [code, info] of oursByWorkerFixed) {
  const w = workerByCode.get(code);
  if (!w) continue;
  const ours = info.days;
  const theirs = Number(w['Payble Days'] || 0);
  totalOursAfter += ours;
  if (Math.abs(ours - theirs) < 0.001) matchAfter++;
  else stillDiffer.push({ code, name: w.Name, dept: w.Department, ours, theirs, diff: ours - theirs, reason: 'sheet value is not a full month or fixed days do not close the gap' });
}
stillDiffer.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

// 4. money
function moneyFor(payableDays) {
  let total = 0;
  for (const w of workerRows) {
    const code = w['Emp Code'];
    const info = oursByWorker.get(code);
    if (!info) continue;
    const days = Number(w['Days In Months'] || 30) || 30;
    const gross = Number(w['M.Gross'] || 0);
    const wh = Number(w['Working Hours'] || 8) || 8;
    const otHours = Number(w['OT Hours'] || 0);
    const allowances = Number(w['Allownces'] || 0);
    const adjAmount = Number(w['Adj. Amount'] || 0);
    const advance = Number(w['Advance'] || 0);
    const gatePassHours = Number(w['Gate Pass Hours'] || 0);
    const dayValue = gross / days;
    const regular = dayValue * payableDays;
    const otAmount = otHours * (gross / days / wh);
    const ssf = 12170 * 0.2 * (payableDays / 30);
    const gatePass = gatePassHours * (gross / days / wh);
    total += regular + otAmount + ssf + allowances + adjAmount + advance + gatePass;
  }
  return total;
}
const ourMoney = moneyFor(null); // placeholder
// use fixed payable days per worker
let moneyOur = 0;
for (const w of workerRows) {
  const code = w['Emp Code'];
  const info = oursByWorkerFixed.get(code);
  if (!info) continue;
  const days = Number(w['Days In Months'] || 30) || 30;
  const gross = Number(w['M.Gross'] || 0);
  const wh = Number(w['Working Hours'] || 8) || 8;
  const otHours = Number(w['OT Hours'] || 0);
  const allowances = Number(w['Allownces'] || 0);
  const adjAmount = Number(w['Adj. Amount'] || 0);
  const advance = Number(w['Advance'] || 0);
  const gatePassHours = Number(w['Gate Pass Hours'] || 0);
  const payableDays = info.days;
  const dayValue = gross / days;
  const regular = dayValue * payableDays;
  const otAmount = otHours * (gross / days / wh);
  const ssf = 12170 * 0.2 * (payableDays / 30);
  const gatePass = gatePassHours * (gross / days / wh);
  moneyOur += regular + otAmount + ssf + allowances + adjAmount + advance + gatePass;
}
// money using their own payable days
let moneyTheirsDays = 0;
for (const w of workerRows) {
  const code = w['Emp Code'];
  const days = Number(w['Days In Months'] || 30) || 30;
  const gross = Number(w['M.Gross'] || 0);
  const wh = Number(w['Working Hours'] || 8) || 8;
  const otHours = Number(w['OT Hours'] || 0);
  const allowances = Number(w['Allownces'] || 0);
  const adjAmount = Number(w['Adj. Amount'] || 0);
  const advance = Number(w['Advance'] || 0);
  const gatePassHours = Number(w['Gate Pass Hours'] || 0);
  const payableDays = Number(w['Payble Days'] || 0);
  const dayValue = gross / days;
  const regular = dayValue * payableDays;
  const otAmount = otHours * (gross / days / wh);
  const ssf = 12170 * 0.2 * (payableDays / 30);
  const gatePass = gatePassHours * (gross / days / wh);
  moneyTheirsDays += regular + otAmount + ssf + allowances + adjAmount + advance + gatePass;
}
const theirGrandTotal = workerRows.reduce((s, w) => s + Number(w['Gross Salary'] || 0), 0);

// output
const out = [];
out.push('# ISTS Factory Kartik 2083 comparison');
out.push('');
out.push('## Counts');
out.push(`- Workers in worker sheet: ${workers}`);
out.push(`- Muster cells: ${cells}`);
out.push('- Distinct codes:');
for (const [c, n] of Object.entries(codeCounts).sort()) out.push(`  - ${c}: ${n}`);
out.push('');
out.push('## Payable days: before fixed monthly');
out.push(`- Matching workers: ${matchBefore}`);
out.push(`- Not matching: ${diffs.length}`);
out.push(`- Our total: ${totalOursBefore.toFixed(2)}`);
out.push(`- Their total: ${totalTheirs.toFixed(2)}`);
out.push('');
out.push('| Code | Name | Department | Ours | Theirs | Difference |');
out.push('|---|---|---|---:|---:|---:|');
for (const d of diffs) out.push(`| ${d.code} | ${d.name} | ${d.dept} | ${d.ours} | ${d.theirs} | ${d.diff} |`);
out.push('');
out.push('## Payable days: after fixed monthly');
out.push(`- Fixed monthly workers: ${fixedWorkers.length}`);
out.push(`- Matching workers: ${matchAfter}`);
out.push(`- Still not matching: ${stillDiffer.length}`);
out.push(`- Our total: ${totalOursAfter.toFixed(2)}`);
out.push(`- Their total: ${totalTheirs.toFixed(2)}`);
out.push('');
out.push('| Code | Name | Department | Ours | Theirs | Difference | Reason |');
out.push('|---|---|---|---:|---:|---:|---|');
for (const d of stillDiffer) out.push(`| ${d.code} | ${d.name} | ${d.dept} | ${d.ours} | ${d.theirs} | ${d.diff} | ${d.reason} |`);
out.push('');
out.push('## Money');
out.push(`- Our total (fixed monthly applied): ${moneyOur.toFixed(2)}`);
out.push(`- Their grand total from sheet: ${theirGrandTotal.toFixed(2)}`);
out.push(`- Difference: ${(moneyOur - theirGrandTotal).toFixed(2)}`);
out.push(`- Our total using their payable days: ${moneyTheirsDays.toFixed(2)}`);
out.push('');

const text = out.join('\n');
console.log(text);
fs.mkdirSync('docs', { recursive: true });
fs.writeFileSync('docs/ISTS_KARTIK_2083_COMPARISON.md', text);
