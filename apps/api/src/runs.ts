import { existsSync } from 'node:fs';
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { emptyAiAgentSignals, summarizeAiAgentSignals } from './ai-agent-detector.ts';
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
  const runs = await listRuns(paths);
  const next = [summarize(runId, filePath, output), ...runs.filter((r) => r.runId !== runId)];
  await writeJson(paths.runsIndex, { runs: next });
  await backfillSeen(paths);
  await recordSeen(paths, runId, output.jobs, output.meta.scrapedAt);
  return filePath;
}

/** Rebuilds the ledger from the run store, oldest run first so each job keeps
 * the date of the run that found it. */
export async function rebuildSeen(paths: AppPaths): Promise<void> {
  const known = new Set<string>();
  const records = [];

  for (const summary of (await listRuns(paths)).reverse()) {
    const run = await tryReadRunFile(summary.path);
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

  const summaries: RunSummary[] = [];
  let stale = false;
  for (const file of files) {
    const runId = runIdFromFilename(file);
    const cached = indexed.get(runId);
    // An entry with no meta predates the cache carrying it. Reading the file is
    // what the caller would otherwise do for every run, every time.
    if (cached?.meta && isCurrentMeta(cached.meta)) {
      summaries.push({ ...cached, meta: cached.meta });
      continue;
    }
    stale = true;
    const output = await tryReadRunFile(join(paths.runsDir, file));
    if (output) summaries.push(summarize(runId, join(paths.runsDir, file), output));
  }

  if (stale) await tryWriteIndex(paths, summaries);
  return summaries;
}

/** The index is a cache, so failing to refresh it costs a rescan and nothing else. */
async function tryWriteIndex(paths: AppPaths, runs: RunSummary[]): Promise<void> {
  try {
    await writeJson(paths.runsIndex, { runs });
  } catch {
    // A read-only or unwritable data directory still lists runs correctly.
  }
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

function runFile(paths: AppPaths, runId: string): string {
  const name = `${runId}.json`;
  if (isIndexFile(paths, name)) throw new RunNotFoundError(runId);
  return join(paths.runsDir, name);
}

export async function readRun(paths: AppPaths, runId: string): Promise<PersistedRun> {
  const output = await tryReadRunFile(runFile(paths, runId));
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

async function readRunIfItMayHold(
  paths: AppPaths,
  runId: string,
  jobId: string,
): Promise<PersistedRun | null> {
  const raw = await readFile(runFile(paths, runId)).catch(() => {
    throw new RunNotFoundError(runId);
  });
  if (!mayHoldJob(raw, jobId)) return null;
  const output = tryParseRun(raw.toString('utf-8'));
  if (!output) throw new RunNotFoundError(runId);
  return output;
}

const CONCURRENT_RUN_READS = 32;

export async function readRunsThatMayHold(
  paths: AppPaths,
  runIds: readonly string[],
  jobId: string,
): Promise<{ runId: string; output: PersistedRun }[]> {
  const outputs: (PersistedRun | null)[] = runIds.map(() => null);
  const pending = runIds.entries();
  const worker = async () => {
    for (const [i, runId] of pending) outputs[i] = await readRunIfItMayHold(paths, runId, jobId);
  };
  await Promise.all(Array.from({ length: CONCURRENT_RUN_READS }, worker));
  return runIds.flatMap((runId, i) => {
    const output = outputs[i];
    return output ? [{ runId, output }] : [];
  });
}

export async function removeRun(paths: AppPaths, runId: string): Promise<string> {
  const filePath = runFile(paths, runId);
  if (!existsSync(filePath)) throw new RunNotFoundError(runId);
  await unlink(filePath);
  const runs = (await listRuns(paths)).filter((r) => r.runId !== runId);
  await writeJson(paths.runsIndex, { runs });
  return filePath;
}
