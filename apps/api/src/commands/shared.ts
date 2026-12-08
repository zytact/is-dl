import type { Ctx } from '../cli-context.ts';
import type { AppPaths } from '../paths.ts';
import { parseNumber } from '../config.ts';
import { CliError } from '../errors.ts';
import { listingRank } from '../listing.ts';
import { listRuns, readRun, readRunsThatMayHold, resolveRunId } from '../runs.ts';
import { isJobSource, JOB_SOURCES, type JobListing, type JobSource } from '../types.ts';

export const GLOBAL_OPTIONS = {
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  verbose: { type: 'boolean' },
  config: { type: 'string' },
  'no-config': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
} as const;

/** Turns a parseArgs rejection into the documented usage exit code. */
export function usage<T>(parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    throw new CliError('USAGE', err instanceof Error ? err.message : String(err));
  }
}

export function readNumberFlag(value: string | undefined, flag: string): number | undefined {
  return value === undefined ? undefined : parseNumber(value, flag, 'USAGE');
}

export function readSourceFlag(value: string | undefined): JobSource | undefined {
  if (value === undefined) return undefined;
  if (!isJobSource(value)) {
    throw new CliError(
      'USAGE',
      `Unknown --source "${value}". Use one of: ${JOB_SOURCES.join(', ')}`,
    );
  }
  return value;
}

async function readRunRef(paths: AppPaths, ref: string) {
  const runId = await resolveRunId(paths, ref);
  return { runId, output: await readRun(paths, runId) };
}

/** The newest run's copy of a job, unless an older run kept more of it. See `listingRank`. */
export async function findJob(
  ctx: Ctx,
  jobId: string,
  fromRun: string | undefined,
  source: JobSource | undefined,
): Promise<{ job: JobListing; runId: string } | null> {
  const runs = fromRun
    ? [await readRunRef(ctx.paths, fromRun)]
    : await readRunsThatMayHold(
        ctx.paths,
        (await listRuns(ctx.paths)).map((run) => run.runId),
        jobId,
      );

  let match: { job: JobListing; runId: string } | null = null;
  const boards = new Set<JobSource>();
  for (const { runId, output } of runs) {
    for (const job of output.jobs) {
      if (job.jobId !== jobId) continue;
      if (source && job.source !== source) continue;
      boards.add(job.source);
      if (!match || listingRank(job) > listingRank(match.job)) match = { job, runId };
    }
  }

  if (boards.size > 1) {
    throw new CliError(
      'USAGE',
      `${jobId} is a job on ${[...boards].join(' and ')}. Pass --source to pick one.`,
    );
  }
  return match;
}
