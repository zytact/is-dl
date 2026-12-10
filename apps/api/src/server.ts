import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { AppPaths } from './paths.ts';
import {
  listRuns,
  newRunId,
  readRun,
  removeRun,
  RunNotFoundError,
  runFilePath,
  runIdFromFilename,
  saveRun,
} from './runs.ts';
import { type LoadedConfig, resolveSearch, type SearchSettings } from './config.ts';
import { CliError } from './errors.ts';
import { readSearchBody, search, type Triage } from './search.ts';
import type { RunListEntry } from './types.ts';

/** One open `/api/logs` stream. `end` is what lets shutdown release the socket. */
interface SseClient {
  send: (frame: Uint8Array) => void;
  end: () => void;
}

let currentLogs: string[] = [];
let activeScrape: AbortController | null = null;
const sseClients = new Set<SseClient>();
const sseEncoder = new TextEncoder();

function sseFrame(payload: unknown): Uint8Array {
  return sseEncoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function broadcast(payload: unknown): void {
  const frame = sseFrame(payload);
  for (const client of sseClients) {
    try {
      client.send(frame);
    } catch {
      // ignore broken pipes
    }
  }
}

const addLog = (msg: string) => {
  currentLogs.push(msg);
  broadcast({ type: 'log', message: msg });
};

const statusEvent = () => ({ type: 'status', isScraping: activeScrape !== null });

const CACHED_RUN_LIMIT = 16;
const jsonEncoder = new TextEncoder();

interface CachedRunFile {
  mtimeNs: bigint;
  size: bigint;
  bytes: Uint8Array;
}

interface ReadCache {
  results: { signature: string; bytes: Uint8Array } | null;
  runs: Map<string, CachedRunFile>;
}

function forgetRun(cache: ReadCache, runId: string): void {
  cache.results = null;
  cache.runs.delete(runId);
}

async function statOrNull(path: string) {
  return stat(path, { bigint: true }).catch(() => null);
}

async function runsSignature(paths: AppPaths): Promise<string> {
  const [dir, index] = await Promise.all([statOrNull(paths.runsDir), statOrNull(paths.runsIndex)]);
  const dirPart = dir ? `${dir.mtimeNs}:${dir.ctimeNs}` : '-';
  const indexPart = index ? `${index.mtimeNs}:${index.ctimeNs}:${index.size}` : '-';
  return `${dirPart}|${indexPart}`;
}

function jsonBytes(bytes: Uint8Array): Response {
  return new Response(bytes, { headers: { 'Content-Type': 'application/json' } });
}

async function resultsList(paths: AppPaths, cache: ReadCache): Promise<Response> {
  const before = await runsSignature(paths);
  if (cache.results?.signature === before) return jsonBytes(cache.results.bytes);
  const results = (await listRuns(paths)).map(
    (run): RunListEntry => ({
      filename: `${run.runId}.json`,
      meta: run.meta,
      count: run.count,
    }),
  );
  const bytes = jsonEncoder.encode(JSON.stringify({ results }));
  const after = await runsSignature(paths);
  cache.results = before === after ? { signature: after, bytes } : null;
  return jsonBytes(bytes);
}

async function runFileResponse(paths: AppPaths, cache: ReadCache, runId: string) {
  const file = await statOrNull(runFilePath(paths, runId));
  const cached = cache.runs.get(runId);
  if (file && cached && cached.mtimeNs === file.mtimeNs && cached.size === file.size) {
    cache.runs.delete(runId);
    cache.runs.set(runId, cached);
    return jsonBytes(cached.bytes);
  }
  const bytes = jsonEncoder.encode(JSON.stringify(await readRun(paths, runId)));
  cache.runs.delete(runId);
  if (file) cache.runs.set(runId, { mtimeNs: file.mtimeNs, size: file.size, bytes });
  const [oldest] = cache.runs.keys();
  if (cache.runs.size > CACHED_RUN_LIMIT && oldest !== undefined) cache.runs.delete(oldest);
  return jsonBytes(bytes);
}

async function handleRequest(req: Request, options: ServerOptions, cache: ReadCache) {
  const { paths } = options;
  const url = new URL(req.url);

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      headers: {
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  }

  if (url.pathname === '/api/logs' && req.method === 'GET') {
    const stream = new ReadableStream({
      start(controller) {
        let closed = false;
        const client: SseClient = {
          send: (frame) => {
            if (!closed) controller.enqueue(frame);
          },
          end: () => {
            if (closed) return;
            closed = true;
            sseClients.delete(client);
            controller.close();
          },
        };

        sseClients.add(client);

        client.send(sseFrame(statusEvent()));
        for (const log of currentLogs) {
          client.send(sseFrame({ type: 'log', message: log }));
        }

        req.signal.addEventListener('abort', () => client.end());
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  }

  if (url.pathname === '/api/scrape' && req.method === 'POST') {
    let settings: SearchSettings;
    let triage: Triage;
    try {
      const { flags, triage: asked } = readSearchBody(await req.json());
      settings = resolveSearch({ config: options.config, env: options.env, flags });
      triage = asked;
    } catch (err) {
      const error = err instanceof CliError ? err.message : 'Invalid request body';
      return Response.json({ error }, { status: 400 });
    }

    if (!settings.keywords) {
      return Response.json({ error: 'Keywords are required' }, { status: 400 });
    }

    if (activeScrape) {
      return Response.json({ error: 'Scraping already in progress' }, { status: 400 });
    }

    const controller = new AbortController();
    const { signal } = controller;
    activeScrape = controller;
    currentLogs = [];
    broadcast(statusEvent());

    search(paths, settings, triage, addLog, signal)
      .then(async (output) => {
        const runId = newRunId();
        const outPath = await saveRun(paths, runId, output);
        forgetRun(cache, runId);
        addLog(`\n--- SCRAPE FINISHED: ${outPath} ---`);
      })
      .catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        addLog(signal.aborted ? '\n--- SCRAPE ABORTED ---' : `\n--- SCRAPE FAILED: ${reason} ---`);
      })
      .finally(() => {
        activeScrape = null;
        broadcast(statusEvent());
      });

    return Response.json({ success: true, message: 'Scraper started' });
  }

  if (url.pathname === '/api/abort' && req.method === 'POST') {
    if (!activeScrape) {
      return Response.json({ error: 'No active scrape to abort' }, { status: 409 });
    }

    addLog('[SYSTEM] Abort requested.');
    activeScrape.abort();
    return Response.json({ success: true, message: 'Abort signaled' });
  }

  if (url.pathname === '/api/results' && req.method === 'GET') {
    try {
      return await resultsList(paths, cache);
    } catch {
      return Response.json({ results: [] });
    }
  }

  if (url.pathname === '/api/results/export' && req.method === 'GET') {
    try {
      const jsonFiles = (await listRuns(paths)).map((run) => `${run.runId}.json`);

      if (jsonFiles.length === 0) {
        return new Response('No results to export', { status: 404 });
      }

      const { default: archiver } = await import('archiver');
      const archive = archiver('zip', { zlib: { level: 1 } });
      const passThrough = new PassThrough();

      archive.on('error', () => {
        // The stream ends; the client sees a truncated archive.
      });

      archive.pipe(passThrough);

      for (const file of jsonFiles) {
        archive.append(createReadStream(join(paths.runsDir, file)), { name: file });
      }

      void archive.finalize();

      return new Response(Readable.toWeb(passThrough), {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="results-export.zip"',
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Export failed';
      return new Response(message, { status: 500 });
    }
  }

  if (url.pathname.startsWith('/api/results/') && req.method === 'DELETE') {
    const rawName = url.pathname.split('/').pop();
    const decodedName = rawName ? decodeURIComponent(rawName) : null;
    const filename = decodedName ? decodedName.split('/').pop() : null;
    if (!filename || !filename.endsWith('.json')) {
      return new Response('Invalid filename', { status: 400 });
    }

    try {
      const runId = runIdFromFilename(filename);
      await removeRun(paths, runId);
      forgetRun(cache, runId);
      return Response.json({ success: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete';
      return new Response(message, { status: err instanceof RunNotFoundError ? 404 : 500 });
    }
  }

  if (url.pathname.startsWith('/api/results/') && req.method === 'GET') {
    const filename = url.pathname.split('/').pop();
    if (filename?.endsWith('.json')) {
      try {
        return await runFileResponse(paths, cache, runIdFromFilename(filename));
      } catch {
        return new Response('Not found', { status: 404 });
      }
    }
  }

  return new Response('Not found', { status: 404 });
}

export interface ServerOptions {
  port: number;
  host: string;
  paths: AppPaths;
  /** `/api/scrape` resolves its body over these, the way `search` resolves its flags. */
  config: LoadedConfig;
  env: NodeJS.ProcessEnv;
  onLog?: (msg: string) => void;
}

export interface RunningServer {
  address: string;
  /**
   * Stops listening and releases everything holding the event loop open, so the
   * process exits on its own. A listening socket alone keeps Node alive, and an
   * open SSE stream keeps its connection alive on top of that.
   */
  close(): Promise<void>;
}

/** Resolves once the socket is bound. */
export function startServer(options: ServerOptions): Promise<RunningServer> {
  const log = options.onLog ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const cache: ReadCache = { results: null, runs: new Map() };
  const server = createServer((req, res) => {
    void respond(req, res, options, cache, log);
  });

  const close = (): Promise<void> => {
    // A scrape in flight owns a browser, which would outlive the server.
    activeScrape?.abort();
    // Deleting the current entry mid-iteration is safe on a Set.
    for (const client of sseClients) client.end();

    return new Promise((resolve) => {
      server.close(() => resolve());
      // The streams above ended cleanly. Whatever is still attached is a client
      // that went away without closing its socket, and `close` would wait for
      // it forever, which is the hang this exists to prevent.
      server.closeAllConnections();
    });
  };

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      resolve({ address: `http://${options.host}:${options.port}`, close });
    });
  });
}

async function respond(
  req: IncomingMessage,
  res: ServerResponse,
  options: ServerOptions,
  cache: ReadCache,
  log: (msg: string) => void,
) {
  const abortController = new AbortController();
  req.on('close', () => abortController.abort());

  try {
    const request = nodeRequestToFetchRequest(req, abortController.signal);
    const response = await handleRequest(request, options, cache);
    await writeFetchResponse(res, response);
  } catch (err) {
    if (abortController.signal.aborted) {
      return;
    }

    log(`Request failed: ${err instanceof Error ? err.message : String(err)}`);
    res.writeHead(500, { 'Access-Control-Allow-Origin': '*' });
    res.end('Internal server error');
  }
}

function nodeRequestToFetchRequest(req: IncomingMessage, signal: AbortSignal) {
  const host = req.headers.host ?? 'localhost:3000';
  const url = `http://${host}${req.url ?? '/'}`;
  const headers = new Headers();

  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(name, item);
      }
    } else if (typeof value === 'string') {
      headers.set(name, value);
    }
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: req.method,
    headers,
    signal,
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = Readable.toWeb(req) as ReadableStream;
    init.duplex = 'half';
  }

  return new Request(url, init);
}

async function writeFetchResponse(res: ServerResponse, response: Response) {
  res.statusCode = response.status;
  res.setHeader('Access-Control-Allow-Origin', '*');
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });

  if (!response.body) {
    res.end();
    return;
  }

  await new Promise<void>((resolve, reject) => {
    Readable.fromWeb(response.body as ReadableStream<Uint8Array>)
      .on('error', reject)
      .on('end', resolve)
      .pipe(res);
  });
}
