import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { connect as tcp } from 'node:net';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ClientMsg, ServerMsg } from '../../src/shared/protocol';
import { startServer } from '../../src/server/static';

type Server = Awaited<ReturnType<typeof startServer>>;

let staticDir: string;
beforeAll(() => {
  staticDir = mkdtempSync(join(tmpdir(), 'starmane-static-'));
  mkdirSync(join(staticDir, 'assets'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>Starmane</title>');
  writeFileSync(join(staticDir, 'assets', 'app-abc.js'), 'console.log(1)');
  writeFileSync(join(staticDir, 'assets', 'style.css'), 'body{}');
  writeFileSync(join(tmpdir(), 'starmane-secret.txt'), 'secret');
});

const servers: Server[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  for (const s of servers.splice(0)) await s.close();
});

async function boot(): Promise<Server> {
  const s = await startServer({ port: 0, staticDir });
  servers.push(s);
  return s;
}

class Client {
  readonly inbox: ServerMsg[] = [];
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      this.inbox.push(JSON.parse(d.toString()));
      this.waiters.splice(0).forEach((w) => w());
    });
  }
  send(m: ClientMsg | string): void {
    this.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }
  async next<T extends ServerMsg['t']>(t: T): Promise<Extract<ServerMsg, { t: T }>> {
    for (;;) {
      const i = this.inbox.findIndex((m) => m.t === t);
      if (i >= 0) return this.inbox.splice(i, 1)[0] as Extract<ServerMsg, { t: T }>;
      await Promise.race([
        new Promise<void>((r) => this.waiters.push(r)),
        new Promise<void>((_, rej) => setTimeout(() => rej(new Error(`timed out waiting for ${t}`)), 3000)),
      ]);
    }
  }
}

async function connect(port: number): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  sockets.push(ws);
  const c = new Client(ws);
  await new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', rej);
  });
  return c;
}

function get(port: number, path: string, method = 'GET'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('websocket server', () => {
  it('two ws clients create, join, start and each get a private view', async () => {
    const { port } = await boot();
    const ann = await connect(port);
    const ben = await connect(port);
    ann.send({ t: 'create', name: 'Ann', avatar: 0 });
    const aj = await ann.next('joined');
    ben.send({ t: 'join', code: aj.code, name: 'Ben', avatar: 1 });
    const bj = await ben.next('joined');
    await ann.next('lobby');
    ann.send({ t: 'start' });
    const ag = await ann.next('game');
    const bg = await ben.next('game');
    expect(ag.view.you).toBe(aj.you);
    expect(bg.view.you).toBe(bj.you);
    expect(JSON.stringify(ag)).not.toContain(bj.token);
    expect(JSON.stringify(bg)).not.toContain(aj.token);
  });

  it('malformed JSON gets an error and the socket stays open', async () => {
    const { port } = await boot();
    const c = await connect(port);
    for (const bad of ['{nope', '42', 'null', '[]', '{"t":5}', '{}', JSON.stringify({ t: 'x', pad: 'a'.repeat(20000) })]) {
      c.send(bad);
      expect((await c.next('error')).message).toBeTruthy();
    }
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    c.send({ t: 'create', name: 'Ann', avatar: 0 });
    await c.next('joined');
  });

  it('upgrade on a path other than /ws is refused', async () => {
    const { port } = await boot();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/other`);
    sockets.push(ws);
    const err = await new Promise<Error>((res) => ws.once('error', res));
    expect(err.message).toMatch(/404|400|Unexpected server response/);
  });

  it('floods are answered with one error and extras are dropped', async () => {
    const { port } = await boot();
    const c = await connect(port);
    for (let i = 0; i < 100; i++) c.send({ t: 'emote', emote: 'shocked' });
    await c.next('error');
    await new Promise((r) => setTimeout(r, 200));
    expect(c.inbox.filter((m) => m.t === 'error').length).toBeLessThanOrEqual(61); // 40 handled errors + 1 flood notice at most
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('a client that disconnects mid-game keeps its seat and can rejoin with its token', async () => {
    const { port } = await boot();
    const ann = await connect(port);
    const ben = await connect(port);
    ann.send({ t: 'create', name: 'Ann', avatar: 0 });
    const aj = await ann.next('joined');
    ben.send({ t: 'join', code: aj.code, name: 'Ben', avatar: 1 });
    const bj = await ben.next('joined');
    ann.send({ t: 'start' });
    await ben.next('game');
    ben.ws.close();
    await new Promise((r) => ben.ws.once('close', r));
    const ben2 = await connect(port);
    ben2.send({ t: 'rejoin', code: aj.code, token: bj.token });
    const back = await ben2.next('joined');
    expect(back.you).toBe(bj.you);
    expect((await ben2.next('game')).view.you).toBe(bj.you);
  });
});

describe('crash hardening', () => {
  it('a peer reset during a refused upgrade does not crash the server', async () => {
    const { port } = await boot();
    for (let i = 0; i < 5; i++) {
      const raw = tcp(port, '127.0.0.1');
      raw.on('error', () => {});
      raw.write('GET /nope HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
      raw.resetAndDestroy();
    }
    await new Promise((r) => setTimeout(r, 100));
    expect((await get(port, '/healthz')).body).toBe('ok');
  });

  it('a failure while closing a connection does not crash the server', async () => {
    const s = await startServer({
      port: 0,
      staticDir,
      manager: { handle: () => {}, close: () => { throw new Error('boom'); } },
    });
    servers.push(s);
    const c = await connect(s.port);
    c.ws.close();
    await new Promise((r) => c.ws.once('close', r));
    await new Promise((r) => setTimeout(r, 100));
    expect((await get(s.port, '/healthz')).body).toBe('ok');
  });
});

describe('static hosting', () => {
  it('healthz answers ok', async () => {
    const { port } = await boot();
    const r = await get(port, '/healthz');
    expect(r.status).toBe(200);
    expect(r.body).toBe('ok');
  });

  it('../ paths are refused', async () => {
    const { port } = await boot();
    for (const p of ['/../starmane-secret.txt', '/%2e%2e/starmane-secret.txt', '/assets/..%2f..%2fstarmane-secret.txt', '/%2e%2e%2fstarmane-secret.txt', '//etc/passwd', '/a%00b']) {
      const r = await get(port, p);
      expect([400, 404], p).toContain(r.status);
      expect(r.body).not.toContain('secret');
    }
  });

  it('serves files with MIME types, cache headers, SPA fallback and 404s', async () => {
    const { port } = await boot();
    const idx = await get(port, '/');
    expect(idx.status).toBe(200);
    expect(String(idx.headers['content-type'])).toContain('text/html');
    expect(idx.headers['cache-control']).toBe('no-cache');
    const js = await get(port, '/assets/app-abc.js');
    expect(String(js.headers['content-type'])).toContain('text/javascript');
    expect(String(js.headers['cache-control'])).toContain('immutable');
    expect(String((await get(port, '/assets/style.css')).headers['content-type'])).toContain('text/css');
    const spa = await get(port, '/room/ABCD');
    expect(spa.status).toBe(200);
    expect(spa.body).toContain('Starmane');
    expect((await get(port, '/missing.png')).status).toBe(404);
    expect((await get(port, '/', 'POST')).status).toBe(405);
    const head = await get(port, '/', 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
  });
});
