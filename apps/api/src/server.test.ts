import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import type { LoadedConfig } from './config.ts';
import type { AppPaths } from './paths.ts';
import { startServer } from './server.ts';

vi.mock('./search.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./search.ts')>()),
  search: (
    _paths: unknown,
    _settings: unknown,
    _triage: unknown,
    _log: unknown,
    signal: AbortSignal,
  ) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Scrape aborted')));
    }),
}));

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

const NO_CONFIG: LoadedConfig = { file: null, base: {}, profiles: {}, serve: {}, resume: {} };

async function paths(): Promise<AppPaths> {
  const data = await mkdtemp(join(tmpdir(), 'is-dl-server-'));
  return { runsDir: join(data, 'runs'), runsIndex: join(data, 'runs', 'index.json') } as AppPaths;
}

/**
 * The listening socket and any open SSE stream each keep Node's event loop
 * alive, so a server that never closes turns SIGTERM into a hang.
 */
test('closing releases the port with a log stream still open', async () => {
  const port = await freePort();
  const server = await startServer({
    port,
    host: '127.0.0.1',
    paths: await paths(),
    config: NO_CONFIG,
    env: {},
    onLog: () => {},
  });

  const logs = await fetch(`${server.address}/api/logs`);
  expect(logs.ok).toBe(true);

  // A client that goes away without closing its socket is the case that used to
  // make `close` wait forever.
  const abandoned = new AbortController();
  void fetch(`${server.address}/api/logs`, { signal: abandoned.signal }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 100));
  abandoned.abort();

  await server.close();

  await expect(fetch(`${server.address}/api/results`)).rejects.toThrow();

  // Binding the same port again is the proof the socket is gone.
  const second = await startServer({
    port,
    host: '127.0.0.1',
    paths: await paths(),
    config: NO_CONFIG,
    env: {},
    onLog: () => {},
  });
  await second.close();
});

/** A POST whose headers arrive now and whose body arrives when `send` is called. */
function slowPost(url: string, body: string) {
  const req = request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  });
  const response = new Promise<{ status: number; text: string }>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => (text += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
  });
  req.flushHeaders();
  return { send: () => req.end(body), response };
}

test('two scrape requests that overlap cannot both start a scrape', async () => {
  const server = await startServer({
    port: await freePort(),
    host: '127.0.0.1',
    paths: await paths(),
    config: NO_CONFIG,
    env: {},
    onLog: () => {},
  });
  const body = JSON.stringify({ keywords: 'developer', sources: 'unstop' });

  const first = slowPost(`${server.address}/api/scrape`, body);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const second = await fetch(`${server.address}/api/scrape`, { method: 'POST', body });
  first.send();

  expect(second.status).toBe(200);
  expect(await first.response).toEqual({
    status: 400,
    text: JSON.stringify({ error: 'Scraping already in progress' }),
  });
  await server.close();
});
