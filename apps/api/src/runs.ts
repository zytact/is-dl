import { existsSync } from 'node:fs';
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { emptyAiAgentSignals, summarizeAiAgentSignals } from './ai-agent-detector.ts';
import { CONCURRENT_FILE_READS, mapConcurrent } from './concurrent.ts';
import { CliError } from './errors.ts';
import { ensureDir } from './fs.ts';
import { isRecord } from './parse.ts';
import type { AppPaths } from './paths.ts';
import { emptyPay, summarizePay } from './pay.ts';
import { appendSeen, newSeenRecords, readSeen, recordSeen } from './seen.ts';
import {
  isJobSource,
  type JobListing,
  type PersistedMeta,
  type PersistedRun,
  type ScraperOutput,
} from './types.ts';

const JOB_INDEX_VERSION = 2;

interface FileStamp {
  mtimeNs: string;
  size: number;
}

interface IndexedRun extends FileStamp {
  jobIds: readonly string[];
}

type JobIndex = Map<string, IndexedRun>;

export class RunNotFoundError extends CliError {
  constructor(runId: string) {
    super('ERROR', `Run not found: ${runId}`);
  }
}

type AddedJobFields = 'source' | 'aiAgentSignals' | 'pay' | 'locationConflict';
type AddedMetaFields = 'sources' | 'aiAgentSummary' | 'paySummary';

type StoredJob = Omit<JobListing, AddedJobFields> & Partial<Pick<JobListing, AddedJobFields>>;
type StoredMeta = Omit<PersistedMeta, AddedMetaFields> &
  Partial<Pick<PersistedMeta, AddedMetaFields>>;

export interface RunSummary {
  runId: string;
  path: string;
  scrapedAt: string;
  query: string;
  location: string;
  count: number;
  /**
   * The run's own metadata, cached so that listing history does not mean
   * parsing every saved listing. An entry written before this existed has none,
   * and `listRuns` refills it from the file.
   */
  meta: PersistedMeta;
}

export function newRunId(now: Date = new Date()): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

export function runIdFromFilename(filename: string): string {
  return basename(filename).replace(/\.json$/, '');
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

function summarize(runId: string, filePath: string, output: PersistedRun): RunSummary {
  return {
    runId,
    path: filePath,
    scrapedAt: output.meta.scrapedAt,
    query: output.meta.query,
    location: output.meta.location,
    count: output.jobs.length,
    meta: output.meta,
  };
}

/** Writes to an explicit directory and leaves the run index alone. */
export async function writeRunTo(
  dir: string,
  runId: string,
  output: ScraperOutput,
): Promise<string> {
  await ensureDir(dir);
  const filePath = join(dir, `${runId}.json`);
  await writeJson(filePath, output);
  return filePath;
}

/** Saving a run is also what puts its jobs in the seen ledger. */
export async function saveRun(
  paths: AppPaths,
  runId: string,
  output: ScraperOutput,
): Promise<string> {
  const filePath = await writeRunTo(paths.runsDir, runId, output);
  const stamp = await stampOf(filePath);
  const runs = await listRuns(paths);
  await writeRunsIndex(paths, [
    summarize(runId, filePath, output),
    ...runs.filter((r) => r.runId !== runId),
  ]);
  if (stamp) {
    await updateJobIndex(paths, (index) => {
      index.set(runId, { ...stamp, jobIds: jobIdsOf(output) });
    });
  }
  await backfillSeen(paths);
  await recordSeen(paths, runId, output.jobs, output.meta.scrapedAt);
  return filePath;
}

/** Rebuilds the ledger from the run store, oldest run first so each job keeps
 * the date of the run that found it. */
export async function rebuildSeen(paths: AppPaths): Promise<void> {
  const known = new Set<string>();
  const records = [];
  const oldestFirst = (await listRuns(paths)).reverse();
  const runs = await mapConcurrent(oldestFirst, CONCURRENT_FILE_READS, (summary) =>
    tryReadRunFile(summary.path),
  );

  for (const [i, summary] of oldestFirst.entries()) {
    const run = runs[i];
    if (!run) continue;
    for (const record of newSeenRecords(run.jobs, known, summary.runId, summary.scrapedAt)) {
      known.add(record.key);
      records.push(record);
    }
  }

  await appendSeen(paths.seenLog, records);
}

/**
 * Every path that touches the ledger goes through this first. Guarding only the
 * read would strand a user who upgrades and runs a plain search: that search
 * writes a ledger holding its own jobs, the file now exists, and every earlier
 * run is lost for good.
 */
async function backfillSeen(paths: AppPaths): Promise<void> {
  if (!existsSync(paths.seenLog)) await rebuildSeen(paths);
}

/** The keys `--exclude-seen` filters on. */
export async function knownJobKeys(paths: AppPaths): Promise<Set<string>> {
  await backfillSeen(paths);
  return new Set((await readSeen(paths.seenLog)).keys());
}

function isCurrentMeta(meta: StoredMeta): meta is PersistedMeta {
  return (
    meta.sources !== undefined && meta.aiAgentSummary !== undefined && meta.paySummary !== undefined
  );
}

/** An index entry as it is on disk, which may predate any field added since. */
type CachedSummary = Omit<RunSummary, 'meta'> & { meta?: StoredMeta };

/** The index is a cache. A directory scan is the source of truth when it is stale. */
export async function listRuns(paths: AppPaths): Promise<RunSummary[]> {
  if (!existsSync(paths.runsDir)) return [];

  const files = (await readdir(paths.runsDir))
    .filter((f) => f.endsWith('.json') && !isIndexFile(paths, f))
    .sort()
    .reverse();

  const indexed = new Map<string, CachedSummary>();
  if (existsSync(paths.runsIndex)) {
    try {
      const parsed = JSON.parse(await readFile(paths.runsIndex, 'utf-8')) as {
        runs?: CachedSummary[];
      };
      for (const run of parsed.runs ?? []) indexed.set(run.runId, run);
    } catch {
      // A corrupt index just means we rebuild from disk.
    }
  }

  const listed = await mapConcurrent(files, CONCURRENT_FILE_READS, async (file) => {
    const runId = runIdFromFilename(file);
    const cached = indexed.get(runId);
    if (cached?.meta && isCurrentMeta(cached.meta)) {
      return { kind: 'cached' as const, summary: { ...cached, meta: cached.meta } };
    }
    const filePath = join(paths.runsDir, file);
    const stamp = await stampOf(filePath);
    const output = await tryReadRunFile(filePath);
    if (!output || !stamp) return { kind: 'unreadable' as const };
    const summary = summarize(runId, filePath, output);
    return { kind: 'read' as const, summary, entry: { ...stamp, jobIds: jobIdsOf(output) } };
  });

  const summaries = listed.flatMap((run) => (run.kind === 'unreadable' ? [] : [run.summary]));
  const read = listed.flatMap((run) => (run.kind === 'read' ? [run] : []));
  const stale = listed.some((run) => run.kind !== 'cached') || indexed.size !== summaries.length;
  if (stale) {
    await writeRunsIndex(paths, summaries).catch(() => undefined);
    const present = new Set(files.map(runIdFromFilename));
    await updateJobIndex(paths, (index) => {
      for (const runId of index.keys()) if (!present.has(runId)) index.delete(runId);
      for (const { summary, entry } of read) index.set(summary.runId, entry);
    });
  }
  return summaries;
}

async function writeRunsIndex(paths: AppPaths, runs: readonly RunSummary[]): Promise<void> {
  await writeFile(paths.runsIndex, JSON.stringify({ runs }), 'utf-8');
}

async function stampOf(filePath: string): Promise<FileStamp | null> {
  const stats = await stat(filePath, { bigint: true }).catch(() => null);
  return stats && { mtimeNs: stats.mtimeNs.toString(), size: Number(stats.size) };
}

function sameStamp(a: FileStamp, b: FileStamp): boolean {
  return a.mtimeNs === b.mtimeNs && a.size === b.size;
}

function jobIndexFile(paths: AppPaths): string {
  return join(paths.runsDir, 'jobs.index');
}

function jobIdsOf(output: Pick<ScraperOutput, 'jobs'>): string[] {
  return [...new Set(output.jobs.flatMap((job) => (job.jobId === null ? [] : [job.jobId])))];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isIndexedRun(value: unknown): value is IndexedRun {
  return (
    isRecord(value) &&
    typeof value.mtimeNs === 'string' &&
    typeof value.size === 'number' &&
    isStringArray(value.jobIds)
  );
}

async function readJobIndex(paths: AppPaths): Promise<JobIndex> {
  const index: JobIndex = new Map();
  try {
    const parsed: unknown = JSON.parse(await readFile(jobIndexFile(paths), 'utf-8'));
    if (!isRecord(parsed) || parsed.version !== JOB_INDEX_VERSION || !isRecord(parsed.runs)) {
      return index;
    }
    for (const [runId, entry] of Object.entries(parsed.runs)) {
      if (isIndexedRun(entry)) index.set(runId, entry);
    }
  } catch {
    return index;
  }
  return index;
}

async function tryWriteJobIndex(paths: AppPaths, index: JobIndex): Promise<void> {
  const file = { version: JOB_INDEX_VERSION, runs: Object.fromEntries(index) };
  await writeFile(jobIndexFile(paths), JSON.stringify(file), 'utf-8').catch(() => undefined);
}

async function updateJobIndex(
  paths: AppPaths,
  change: (index: JobIndex) => void | Promise<void>,
): Promise<void> {
  const index = await readJobIndex(paths);
  await change(index);
  await tryWriteJobIndex(paths, index);
}

function normalizeRun(parsed: unknown): PersistedRun | null {
  if (!isRecord(parsed) || !isRecord(parsed.meta) || !Array.isArray(parsed.jobs)) return null;
  const run = parsed as { meta: StoredMeta; jobs: StoredJob[] };
  const legacySource = isJobSource(run.meta.source) ? run.meta.source : 'linkedin';
  const jobs = run.jobs.map((job) => ({
    ...job,
    source: job.source ?? legacySource,
    aiAgentSignals: job.aiAgentSignals ?? emptyAiAgentSignals(),
    pay: job.pay ?? emptyPay(),
    locationConflict: job.locationConflict ?? null,
  }));
  const { sources, aiAgentSummary, paySummary } = run.meta;
  return {
    meta: {
      ...run.meta,
      sources: Array.isArray(sources) ? sources : null,
      aiAgentSummary: aiAgentSummary ?? summarizeAiAgentSignals(jobs),
      paySummary: paySummary ?? summarizePay(jobs),
    },
    jobs,
  };
}

function tryParseRun(text: string): PersistedRun | null {
  try {
    return normalizeRun(JSON.parse(text));
  } catch {
    return null;
  }
}

async function tryReadRunFile(filePath: string): Promise<PersistedRun | null> {
  try {
    return tryParseRun(await readFile(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export async function resolveRunId(paths: AppPaths, ref: string): Promise<string> {
  if (ref !== 'latest') return runIdFromFilename(ref);
  const runs = await listRuns(paths);
  const latest = runs[0];
  if (!latest) throw new CliError('ERROR', 'No runs found. Run: is-dl search -k "..."');
  return latest.runId;
}

function isIndexFile(paths: AppPaths, name: string): boolean {
  return name.toLowerCase() === basename(paths.runsIndex).toLowerCase();
}

export function runFilePath(paths: AppPaths, runId: string): string {
  const name = `${runId}.json`;
  if (isIndexFile(paths, name)) throw new RunNotFoundError(runId);
  return join(paths.runsDir, name);
}

export async function readRun(paths: AppPaths, runId: string): Promise<PersistedRun> {
  const output = await tryReadRunFile(runFilePath(paths, runId));
  if (!output) throw new RunNotFoundError(runId);
  return output;
}

function mayHoldJob(raw: Buffer, jobId: string): boolean {
  return (
    raw.includes(JSON.stringify(jobId)) ||
    raw.includes('\\u') ||
    (jobId.includes('/') && raw.includes('\\/'))
  );
}

async function readUnindexedRun(
  filePath: string,
  runId: string,
  jobId: string,
  stamp: FileStamp,
  discovered: JobIndex,
): Promise<PersistedRun | null> {
  const raw = await readFile(filePath).catch(() => {
    throw new RunNotFoundError(runId);
  });
  const output = tryParseRun(raw.toString('utf-8'));
  if (!output) {
    if (mayHoldJob(raw, jobId)) throw new RunNotFoundError(runId);
    return null;
  }
  const jobIds = jobIdsOf(output);
  discovered.set(runId, { ...stamp, jobIds });
  return jobIds.includes(jobId) ? output : null;
}

async function recordDiscovered(paths: AppPaths, discovered: JobIndex): Promise<void> {
  await updateJobIndex(paths, async (index) => {
    const live = await mapConcurrent(
      [...discovered],
      CONCURRENT_FILE_READS,
      async ([runId, entry]) => {
        const stamp = await stampOf(runFilePath(paths, runId));
        return stamp && sameStamp(entry, stamp) ? [{ runId, entry }] : [];
      },
    );
    for (const { runId, entry } of live.flat()) index.set(runId, entry);
  });
}

export async function readRunsThatMayHold(
  paths: AppPaths,
  runIds: readonly string[],
  jobId: string,
): Promise<{ runId: string; output: PersistedRun }[]> {
  const index = await readJobIndex(paths);
  const discovered: JobIndex = new Map();
  const outputs = await mapConcurrent(runIds, CONCURRENT_FILE_READS, async (runId) => {
    const filePath = runFilePath(paths, runId);
    const stamp = await stampOf(filePath);
    if (!stamp) throw new RunNotFoundError(runId);
    const indexed = index.get(runId);
    if (!indexed || !sameStamp(indexed, stamp)) {
      return readUnindexedRun(filePath, runId, jobId, stamp, discovered);
    }
    return indexed.jobIds.includes(jobId) ? readRun(paths, runId) : null;
  });
  if (discovered.size > 0) await recordDiscovered(paths, discovered);
  return runIds.flatMap((runId, i) => {
    const output = outputs[i];
    return output ? [{ runId, output }] : [];
  });
}

export async function removeRun(paths: AppPaths, runId: string): Promise<string> {
  const filePath = runFilePath(paths, runId);
  if (!existsSync(filePath)) throw new RunNotFoundError(runId);
  await unlink(filePath);
  const runs = (await listRuns(paths)).filter((r) => r.runId !== runId);
  await writeRunsIndex(paths, runs);
  await updateJobIndex(paths, (index) => {
    index.delete(runId);
  });
  return filePath;
}
