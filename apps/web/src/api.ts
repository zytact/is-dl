import type { PersistedRun } from './types';

const RUN_CACHE_LIMIT = 16;
const runCache = new Map<string, PersistedRun>();

export function getCachedRun(filename: string): PersistedRun | undefined {
  const run = runCache.get(filename);
  if (run) rememberRun(filename, run);
  return run;
}

function rememberRun(filename: string, run: PersistedRun): void {
  runCache.delete(filename);
  runCache.set(filename, run);
  for (const oldest of runCache.keys()) {
    if (runCache.size <= RUN_CACHE_LIMIT) break;
    runCache.delete(oldest);
  }
}

export async function fetchRun(filename: string, signal?: AbortSignal): Promise<PersistedRun> {
  const cached = getCachedRun(filename);
  if (cached) return cached;
  const res = await fetch(`/api/results/${filename}`, { signal });
  if (!res.ok) throw new Error('Failed to fetch data payload');
  const run = (await res.json()) as PersistedRun;
  rememberRun(filename, run);
  return run;
}

export async function downloadFrom(url: string, filename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.text()) || 'Download failed');
  const objectUrl = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export function retainCachedRuns(filenames: readonly string[]): void {
  const present = new Set(filenames);
  for (const filename of runCache.keys()) {
    if (!present.has(filename)) runCache.delete(filename);
  }
}

export async function deleteRun(filename: string): Promise<void> {
  const res = await fetch(`/api/results/${filename}`, { method: 'DELETE' });
  if (!res.ok) throw new Error((await res.text()) || 'Failed to delete');
  runCache.delete(filename);
}

export async function errorMessageOf(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const error =
    typeof body === 'object' && body !== null && 'error' in body ? body.error : undefined;
  return typeof error === 'string' && error ? error : response.statusText;
}
