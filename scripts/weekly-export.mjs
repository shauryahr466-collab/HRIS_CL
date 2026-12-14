import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import http from 'node:http';

const dataDir = process.env.DATA_DIR || join(homedir(), '.local', 'share', 'attendance-system');
const backupDir = join(dataDir, 'backups');
mkdirSync(backupDir, { recursive: true });
const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const now = new Date();
const stamp = now.toISOString().slice(0, 10);
const outPath = join(backupDir, `weekly-export-${stamp}.xlsx`);

// login
const loginData = JSON.stringify({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS || 'Admin@12345' });
const loginReq = http.request(new URL('/api/auth/login', base), { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(loginData) } }, (res) => {
  const cookies = res.headers['set-cookie'] || [];
  const sid = (Array.isArray(cookies) ? cookies : [cookies]).find((c) => c.startsWith('sid='));
  const cookie = sid ? sid.split(';')[0] : '';
  let body = '';
  res.on('data', (c) => body += c);
  res.on('end', () => {
    const url = new URL('/api/muster/export', base);
    http.get(url, { headers: { Cookie: cookie } }, (res2) => {
      const chunks = [];
      res2.on('data', (c) => chunks.push(c));
      res2.on('end', () => {
        writeFileSync(outPath, Buffer.concat(chunks));
        console.log(`[weekly-export] saved ${outPath} (${Buffer.concat(chunks).length} bytes)`);
      });
    });
  });
});
loginReq.write(loginData);
loginReq.end();
