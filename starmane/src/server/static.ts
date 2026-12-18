/** One HTTP server for the built client and the game WebSocket, so a single Node process can be deployed anywhere. */
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { ClientMsg, ServerMsg } from '../shared/protocol';
import { RoomManager, type Conn } from './rooms';

const MAX_MESSAGE_BYTES = 16 * 1024;
const FLOOD_LIMIT = 40;
const FLOOD_WINDOW_MS = 1000;
const HEARTBEAT_MS = 30_000;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

const defaultStaticDir = (): string => fileURLToPath(new URL('../../dist/client', import.meta.url));

function reply(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}

/** Maps a request path to a file under `root`, or null when it is malformed or leaves the root. */
function resolveInside(root: string, rawPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (rawPath.startsWith('//') || decoded.includes('\0') || decoded.includes('\\')) return null;
  const parts = decoded.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) return null;
  const file = resolve(root, ...parts);
  return file === root || file.startsWith(root + sep) ? file : null;
}

function serveFile(req: IncomingMessage, res: ServerResponse, file: string, root: string): void {
  const rel = file.slice(root.length + 1).split(sep);
  const cache = rel[0] === 'assets' ? 'public, max-age=31536000, immutable' : 'no-cache';
  const size = statSync(file).size;
  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': size,
    'Cache-Control': cache,
  });
  if (req.method === 'HEAD') return void res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function handleHttp(root: string | null, req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return reply(res, 405, 'Method not allowed');
  }
  const path = (req.url ?? '/').split(/[?#]/)[0];
  if (path === '/healthz') return reply(res, 200, 'ok');
  if (!root) return reply(res, 404, 'Not found');

  const file = resolveInside(root, path);
  if (!file) return reply(res, 400, 'Bad request');
  const isFile = (f: string): boolean => existsSync(f) && statSync(f).isFile();
  if (isFile(file)) return serveFile(req, res, file, root);
  // Extension-less paths are client routes; a missing file with an extension is a real 404.
  const index = join(root, 'index.html');
  if (extname(path) === '' && isFile(index)) return serveFile(req, res, index, root);
  reply(res, 404, 'Not found');
}

/** Parses one frame into a client message, or says why it cannot be one. */
function parseMessage(data: RawData): ClientMsg | string {
  const text = Array.isArray(data) ? Buffer.concat(data).toString() : Buffer.from(data as Buffer).toString();
  if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) return 'Message too large';
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'Message is not valid JSON';
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || typeof (value as { t?: unknown }).t !== 'string') {
    return 'Message needs a type';
  }
  return value as ClientMsg;
}

export async function startServer(opts: {
  port: number;
  staticDir?: string;
  /** Replaces the default RoomManager (tests inject a failing one). */
  manager?: Pick<RoomManager, 'handle' | 'close'>;
}): Promise<{ port: number; close(): Promise<void> }> {
  const dir = opts.staticDir ?? defaultStaticDir();
  const root = existsSync(dir) ? resolve(dir) : null;
  const manager = opts.manager ?? new RoomManager();
  const http = createServer((req, res) => {
    try {
      handleHttp(root, req, res);
    } catch {
      if (!res.headersSent) reply(res, 500, 'Server error');
      else res.destroy();
    }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  http.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '').split(/[?#]/)[0];
    if (path !== '/ws') {
      // Node drops its own socket error listener on upgrade, so a peer reset must not go unhandled.
      socket.on('error', () => {});
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const alive = new WeakSet<WebSocket>();
  wss.on('connection', (ws: WebSocket) => {
    const conn: Conn = {
      id: randomBytes(8).toString('hex'),
      // Views hold live game state, so they are serialised before send returns.
      send(m: ServerMsg) {
        const json = JSON.stringify(m);
        if (ws.readyState === WebSocket.OPEN) ws.send(json);
      },
    };
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('error', () => ws.terminate());

    let windowStart = 0;
    let count = 0;
    ws.on('message', (data) => {
      const now = Date.now();
      if (now - windowStart >= FLOOD_WINDOW_MS) {
        windowStart = now;
        count = 0;
      }
      count++;
      if (count > FLOOD_LIMIT) {
        if (count === FLOOD_LIMIT + 1) conn.send({ t: 'error', message: 'Too many messages, slow down' });
        return;
      }
      const msg = parseMessage(data);
      if (typeof msg === 'string') return conn.send({ t: 'error', message: msg });
      try {
        manager.handle(conn, msg);
      } catch {
        conn.send({ t: 'error', message: 'Something went wrong' });
      }
    });
    ws.on('close', () => {
      try {
        manager.close(conn);
      } catch (err) {
        console.error('Closing a connection failed', err);
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  await new Promise<void>((ok, fail) => {
    http.once('error', fail);
    http.listen(opts.port, ok);
  });

  return {
    port: (http.address() as AddressInfo).port,
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((ok) => wss.close(() => ok()));
      http.closeAllConnections();
      await new Promise<void>((ok) => http.close(() => ok()));
    },
  };
}
