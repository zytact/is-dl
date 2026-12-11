import { summarizeAiAgentSignals } from './ai-agent-detector.ts';
import { mapConcurrent } from './concurrent.ts';
import { CliError } from './errors.ts';
import { summarizePay } from './pay.ts';
import type {
  JobListing,
  JobSource,
  ScraperOutput,
  SearchMeta,
  SearchQuery,
  SourceRun,
} from './types.ts';

export interface SourceContext {
  onLog: (msg: string) => void;
  signal?: AbortSignal;
}

/**
 * A source is built by its own factory, which captures whatever that source
 * needs. LinkedIn takes a browser session, Unstop takes none, and neither has
 * to know about the other's options.
 */
export interface SourceRunner {
  readonly source: JobSource;
  run(query: SearchQuery, ctx: SourceContext): Promise<JobListing[]>;
}

/** Job types compared by their letters, so "Full-time" matches "full-time" and "Full Time". */
export function sameJobType(a: string, b: string): boolean {
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z]/g, '');
  return plain(a) === plain(b);
}

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Scrape aborted');
}

export function waitOrAbort(signal: AbortSignal | undefined, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!signal) {
      setTimeout(resolve, ms);
      return;
    }
    if (signal.aborted) {
      reject(new Error('Scrape aborted'));
      return;
    }
    const timeout = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timeout);
      reject(new Error('Scrape aborted'));
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface SourceGate {
  skip(jobId: string | null, companyName: string | null): boolean;
  report(onLog: (msg: string) => void): void;
}

export function sourceGate(query: SearchQuery, source: JobSource): SourceGate {
  let known = 0;
  const blocked: string[] = [];
  return {
    skip(jobId, companyName) {
      if (jobId !== null && query.known.has(source, jobId)) {
        known++;
        return true;
      }
      if (companyName && query.blocked.has(companyName)) {
        blocked.push(companyName);
        return true;
      }
      return false;
    },
    report(onLog) {
      if (known) onLog(`Skipped ${known} already seen or applied to.`);
      if (blocked.length) {
        onLog(
          `Skipped ${blocked.length} from blocked companies: ${[...new Set(blocked)].join(', ')}.`,
        );
      }
    },
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** After this many listing pages fail in a row, the rest keep a null description. */
const MAX_DESCRIPTION_FAILURES = 3;

/**
 * Builds each job with the description read from its listing's own page, in
 * listing order. Requests run one at a time until one succeeds, so a board
 * that blocks every request fails once instead of `concurrency` times. A
 * failure logs a warning and leaves that description null.
 */
export async function describeEach<T extends { id: string | number }>(
  listings: readonly T[],
  concurrency: number,
  board: {
    fetchDescription: (listing: T, signal?: AbortSignal) => Promise<string | null>;
    toJobListing: (listing: T, description: string | null) => JobListing;
  },
  { onLog, signal }: SourceContext,
): Promise<JobListing[]> {
  let failures = 0;
  let succeeded = false;
  let gaveUp = false;

  const describe = async (listing: T): Promise<JobListing> => {
    if (gaveUp) return board.toJobListing(listing, null);
    checkAbort(signal);
    try {
      const description = await board.fetchDescription(listing, signal);
      failures = 0;
      succeeded = true;
      return board.toJobListing(listing, description);
    } catch (error) {
      checkAbort(signal);
      failures++;
      onLog(`WARNING: no description for listing ${listing.id}: ${message(error)}`);
      if (failures >= MAX_DESCRIPTION_FAILURES && !gaveUp) {
        gaveUp = true;
        onLog('WARNING: listing pages keep failing, so the rest get no description.');
      }
      return board.toJobListing(listing, null);
    }
  };

  const probed: JobListing[] = [];
  for (const listing of listings) {
    if (succeeded || gaveUp) break;
    probed.push(await describe(listing));
  }
  const rest = await mapConcurrent(listings.slice(probed.length), concurrency, describe);
  return [...probed, ...rest];
}

/**
 * Newest first, with undated listings last. Ties break on source then id so the
 * same two result sets always merge into the same order.
 */
function byRecency(a: JobListing, b: JobListing): number {
  if (a.postedAtIso !== b.postedAtIso) {
    if (!a.postedAtIso) return 1;
    if (!b.postedAtIso) return -1;
    return b.postedAtIso.localeCompare(a.postedAtIso);
  }
  if (a.source !== b.source) return a.source.localeCompare(b.source);
  return (a.jobId ?? '').localeCompare(b.jobId ?? '');
}

/** Prefixes every line so two concurrent sources stay readable in one stream. */
function tagLog(onLog: (msg: string) => void, source: JobSource): (msg: string) => void {
  return (msg) => {
    for (const line of msg.split('\n')) onLog(`[${source}] ${line}`);
  };
}

/**
 * A lone source keeps its own exit code, so a LinkedIn-only search with no
 * session still exits 3 and tells the caller to log in.
 */
function failure(failed: Array<{ source: JobSource; error: unknown }>): unknown {
  const only = failed.length === 1 ? failed[0] : undefined;
  if (only) return only.error;

  const codes = new Set(
    failed.map(({ error }) => (error instanceof CliError ? error.code : 'ERROR')),
  );
  const shared = codes.size === 1 ? [...codes][0]! : 'ERROR';
  const detail = failed.map(({ source, error }) => `${source}: ${message(error)}`).join('; ');
  return new CliError(shared, `Every source failed. ${detail}`);
}

type Settled =
  | { runner: SourceRunner; ok: true; jobs: JobListing[] }
  | { runner: SourceRunner; ok: false; error: unknown };

export interface RunSourcesOptions {
  /** Recorded verbatim as `meta.filters`. Per-source filters are the caller's to assemble. */
  filters: SearchMeta['filters'];
  onLog?: (msg: string) => void;
  signal?: AbortSignal;
}

/**
 * Runs every source concurrently and merges the results. One source failing is
 * normal, not fatal: a user with no LinkedIn session still gets Unstop. The
 * command only fails when nothing succeeded.
 */
export async function runSources(
  query: SearchQuery,
  runners: SourceRunner[],
  options: RunSourcesOptions,
): Promise<ScraperOutput> {
  const { filters, signal } = options;
  const onLog = options.onLog ?? console.error;
  if (!runners.length) throw new CliError('USAGE', 'No sources selected.');

  onLog('Search configuration:');
  onLog(`  Sources: ${runners.map((runner) => runner.source).join(', ')}`);
  onLog(`  Keywords: ${query.keywords}`);
  onLog(`  Location: ${query.location || 'Any'}`);
  onLog(`  Limit: ${query.limit} per source`);
  onLog(`  Remote only: ${query.remoteOnly ? 'Yes' : 'No'}\n`);

  const settled = await Promise.all(
    runners.map(async (runner): Promise<Settled> => {
      try {
        const jobs = await runner.run(query, {
          onLog: tagLog(onLog, runner.source),
          signal,
        });
        return { runner, ok: true, jobs };
      } catch (error) {
        if (signal?.aborted) throw error;
        return { runner, ok: false, error };
      }
    }),
  );

  const runs: SourceRun[] = settled.map((result) =>
    result.ok
      ? { source: result.runner.source, status: 'ok', count: result.jobs.length, error: null }
      : { source: result.runner.source, status: 'failed', count: 0, error: message(result.error) },
  );

  for (const run of runs) {
    if (run.status === 'failed') onLog(`WARNING: ${run.source} failed: ${run.error}`);
    else onLog(`${run.source}: ${run.count} jobs.`);
  }

  const ok = settled.filter((result) => result.ok);
  if (!ok.length) {
    throw failure(
      settled.flatMap((result) =>
        result.ok ? [] : [{ source: result.runner.source, error: result.error }],
      ),
    );
  }

  // A single source keeps its own ordering; only a merge needs a common one.
  const jobs = ok.length === 1 ? ok[0]!.jobs : ok.flatMap(({ jobs }) => jobs).sort(byRecency);

  const aiAgentSummary = summarizeAiAgentSignals(jobs);
  const paySummary = summarizePay(jobs);

  onLog(
    `Pay: ${paySummary.paid} paid, ${paySummary.token} token, ${paySummary.unpaid} unpaid, ${paySummary.unstated} unstated`,
  );
  onLog(
    `AI agent signals: ${aiAgentSummary.detectedCount} detected (${aiAgentSummary.highCount} high, ${aiAgentSummary.mediumCount} medium, ${aiAgentSummary.lowCount} low)`,
  );

  return {
    meta: {
      query: query.keywords,
      location: query.location,
      filters,
      scrapedAt: new Date().toISOString(),
      source: ok.map(({ runner }) => runner.source).join(','),
      sources: runs,
      count: jobs.length,
      aiAgentSummary,
      paySummary,
    },
    jobs,
  };
}
