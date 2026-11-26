import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { loadUserBySession } from './auth';

interface Client {
  socket: WebSocket;
  userId: number;
  roleId: number;
}

const clients = new Set<Client>();

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function attachRealtime(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws') return;
    const token = parseCookies(req.headers.cookie).sid;
    const user = token ? loadUserBySession(token) : null;
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { socket: ws, userId: user.id, roleId: user.roleId };
      clients.add(client);
      ws.send(JSON.stringify({ type: 'connected', at: new Date().toISOString() }));
      ws.on('close', () => clients.delete(client));
      ws.on('error', () => clients.delete(client));
      ws.on('message', (raw) => {
        // Heartbeat only - clients cannot publish state changes.
        if (raw.toString() === 'ping') ws.send(JSON.stringify({ type: 'pong', at: new Date().toISOString() }));
      });
    });
  });

  const timer = setInterval(() => {
    for (const c of clients) {
      if (c.socket.readyState === WebSocket.OPEN) c.socket.ping();
    }
  }, 30000);
  timer.unref?.();

  (server as any).__wss = wss;
}

export function broadcast(event: string, payload: unknown = {}) {
  const msg = JSON.stringify({ type: event, payload, at: new Date().toISOString() });
  for (const c of clients) {
    if (c.socket.readyState === WebSocket.OPEN) c.socket.send(msg);
  }
}

export function realtimeStatus() {
  return { connectedClients: clients.size };
}
