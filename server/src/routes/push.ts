import { Router } from 'express';
import express from 'express';
import { admsAckCommand, admsAttlog, admsGetRequest, admsHandshake } from '../devices/adms';

/**
 * ZKTeco ADMS / PUSH endpoints. These are called by biometric terminals, not browsers,
 * so they are not session-authenticated. Keep them on the trusted LAN only.
 */
const router = Router();
const textBody = express.text({ type: '*/*', limit: '5mb' });

router.get('/cdata', (req, res) => {
  const serial = String(req.query.SN ?? '');
  const ip = req.ip;
  if (!serial) return res.status(400).send('SN required');
  if (!req.query.table || req.query.options) {
    return res.type('text/plain').send(admsHandshake(serial, req.query as any, ip));
  }
  return res.type('text/plain').send('OK');
});

router.post('/cdata', textBody, (req, res) => {
  const serial = String(req.query.SN ?? '');
  if (!serial) return res.status(400).send('SN required');
  const table = String(req.query.table ?? 'ATTLOG');
  const body = typeof req.body === 'string' ? req.body : '';
  if (table === 'ATTLOG' || table === 'OPERLOG' || table === 'ATTPHOTO') {
    const result = admsAttlog(serial, body, req.ip, table);
    return res.type('text/plain').send(result.message);
  }
  return res.type('text/plain').send('OK');
});

router.get('/getrequest', (req, res) => {
  const serial = String(req.query.SN ?? '');
  res.type('text/plain').send(serial ? admsGetRequest(serial, req.ip) : 'OK');
});

router.post('/devicecmd', textBody, (req, res) => {
  const serial = String(req.query.SN ?? '');
  const body = typeof req.body === 'string' ? req.body : '';
  res.type('text/plain').send(admsAckCommand(serial, body));
});

router.get('/ping', (_req, res) => {
  res.type('text/plain').send('OK');
});

export default router;
