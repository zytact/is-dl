import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { emptyAiAgentSignals } from './ai-agent-detector.ts';
import { ensureDir } from './fs.ts';
import { emptyPay } from './pay.ts';
import { CliError } from './errors.ts';
import type { AppPaths } from './paths.ts';
import {
  array,
  constantFrom,
  forAll,
  integer,
  map,
  oneOf,
  optional,
  record,
  string,
} from './property.ts';
import {
  knownJobKeys,
  listRuns,
  newRunId,
  readRun,
  readRunsThatMayHold,
  rebuildSeen,
  removeRun,
  saveRun,
} from './runs.ts';
import { readSeen } from './seen.ts';
import type { ScraperOutput } from './types.ts';

/** A temp data directory holding one run file named `legacy.json`. */
async function runsIn(file: unknown): Promise<AppPaths> {
  const data = await mkdtemp(join(tmpdir(), 'is-dl-runs-'));
  const runsDir = join(data, 'runs');
  await ensureDir(runsDir);
  await writeFile(join(runsDir, 'legacy.json'), JSON.stringify(file), 'utf-8');
  return { runsDir, runsIndex: join(runsDir, 'index.json') } as AppPaths;
}

const legacy = {
  meta: {
    query: 'developer',
    location: 'India',
    filters: {},
    scrapedAt: '2026-08-20T10:00:00.000Z',
    source: 'linkedin',
    count: 1,
  },
  jobs: [{ source: 'linkedin', jobId: '1' }],
};

describe('reading a run file written before per-source outcomes', () => {
  test('reports sources as unknown rather than inventing one', async () => {
    const paths = await runsIn(legacy);
    const run = await readRun(paths, 'legacy');
    expect(run.meta.sources).toBeNull();
    expect(run.meta.source).toBe('linkedin');
  });

  test('still summarizes into the run list', async () => {
    const paths = await runsIn(legacy);
    expect(await listRuns(paths)).toMatchObject([
      { runId: 'legacy', query: 'developer', count: 1 },
    ]);
  });

  test('keeps the recorded outcomes when the file has them', async () => {
    const sources = [{ source: 'unstop', status: 'ok', count: 1, error: null }];
    const paths = await runsIn({ ...legacy, meta: { ...legacy.meta, sources } });
    expect((await readRun(paths, 'legacy')).meta.sources).toEqual(sources);
  });

  test('fills every job field a run from before pay and AI-agent detection lacks', async () => {
    const paths = await runsIn({ ...legacy, jobs: [{ jobId: '1', title: 'Engineer' }] });
    const run = await readRun(paths, 'legacy');

    expect(run.jobs).toEqual([
      {
        jobId: '1',
        title: 'Engineer',
        source: 'linkedin',
        aiAgentSignals: emptyAiAgentSignals(),
        pay: emptyPay(),
        locationConflict: null,
      },
    ]);
    expect(run.meta.aiAgentSummary).toEqual({
      detectedCount: 0,
      highCount: 0,
      mediumCount: 0,
      lowCount: 0,
    });
    expect(run.meta.paySummary).toEqual({ paid: 0, token: 0, unpaid: 0, unstated: 1 });
  });
});

describe('the run index as a metadata cache', () => {
  test('carries the run meta, so listing history reads no run files', async () => {
    const paths = await runsIn(legacy);
    await listRuns(paths);
    await writeFile(join(paths.runsDir, 'legacy.json'), 'not json', 'utf-8');

    const [summary] = await listRuns(paths);
    expect(summary?.meta.query).toBe('developer');
    expect(summary?.meta.sources).toBeNull();
  });

  test('refills an index entry written before the meta was cached', async () => {
    const paths = await runsIn(legacy);
    await writeFile(
      paths.runsIndex,
      JSON.stringify({
        runs: [
          {
            runId: 'legacy',
            path: join(paths.runsDir, 'legacy.json'),
            scrapedAt: legacy.meta.scrapedAt,
            query: legacy.meta.query,
            location: legacy.meta.location,
            count: 1,
          },
        ],
      }),
      'utf-8',
    );

    expect((await listRuns(paths))[0]?.meta.query).toBe('developer');

    const written = JSON.parse(await readFile(paths.runsIndex, 'utf-8')) as {
      runs: Array<{ meta?: { query: string } }>;
    };
    expect(written.runs[0]?.meta?.query).toBe('developer');
  });
});

/** An empty data directory with the run store and ledger paths wired up. */
async function emptyStore(): Promise<AppPaths> {
  const data = await mkdtemp(join(tmpdir(), 'is-dl-store-'));
  return {
    runsDir: join(data, 'runs'),
    runsIndex: join(data, 'runs', 'index.json'),
    seenLog: join(data, 'seen.jsonl'),
  } as AppPaths;
}

function output(scrapedAt: string, jobIds: string[]): ScraperOutput {
  return {
    meta: { ...legacy.meta, scrapedAt, sources: [] },
    jobs: jobIds.map((jobId) => ({ source: 'unstop', jobId })),
  } as unknown as ScraperOutput;
}

describe('the seen ledger and the run store', () => {
  test('saving a run adds its jobs to the ledger', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1', '2']));

    const seen = await readSeen(paths.seenLog);
    expect([...seen.keys()]).toEqual(['unstop:1', 'unstop:2']);
    expect(seen.get('unstop:1')?.firstSeenAt).toBe('2026-08-01T00:00:00.000Z');
  });

  test('a job in two runs is credited to the earlier one', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    await saveRun(paths, 'run-2', output('2026-08-02T00:00:00.000Z', ['1', '2']));

    const seen = await readSeen(paths.seenLog);
    expect(seen.get('unstop:1')?.runId).toBe('run-1');
    expect(seen.get('unstop:2')?.runId).toBe('run-2');
  });

  test('a rebuild walks runs oldest first, so each job keeps its real discovery date', async () => {
    const paths = await emptyStore();
    // Written directly, bypassing saveRun, so the ledger starts out empty.
    await ensureDir(paths.runsDir);
    for (const [runId, at, ids] of [
      ['2026-08-02', '2026-08-02T00:00:00.000Z', ['1', '3']],
      ['2026-08-01', '2026-08-01T00:00:00.000Z', ['1', '2']],
    ] as const) {
      await writeFile(
        join(paths.runsDir, `${runId}.json`),
        JSON.stringify(output(at, [...ids])),
        'utf-8',
      );
    }

    await rebuildSeen(paths);
    const seen = await readSeen(paths.seenLog);
    expect(seen.size).toBe(3);
    expect(seen.get('unstop:1')?.runId).toBe('2026-08-01');
    expect(seen.get('unstop:3')?.runId).toBe('2026-08-02');
  });

  test('the first filtered search backfills from runs made before the ledger existed', async () => {
    const paths = await emptyStore();
    await ensureDir(paths.runsDir);
    await writeFile(
      join(paths.runsDir, 'old.json'),
      JSON.stringify(output('2026-07-01T00:00:00.000Z', ['9'])),
      'utf-8',
    );

    expect([...(await knownJobKeys(paths))]).toEqual(['unstop:9']);
  });

  test('a plain search still backfills, so an unfiltered run cannot strand the history', async () => {
    const paths = await emptyStore();
    await ensureDir(paths.runsDir);
    await writeFile(
      join(paths.runsDir, 'old.json'),
      JSON.stringify(output('2026-07-01T00:00:00.000Z', ['9'])),
      'utf-8',
    );

    // No --exclude-seen here: this run only writes the ledger, it does not read it.
    await saveRun(paths, 'new', output('2026-08-01T00:00:00.000Z', ['10']));

    expect([...(await knownJobKeys(paths))].sort()).toEqual(['unstop:10', 'unstop:9']);
  });

  test('no runs and no ledger is not an error', async () => {
    expect([...(await knownJobKeys(await emptyStore()))]).toEqual([]);
  });
});

describe('removing a run', () => {
  test('the run index is not a run, whatever its case', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));

    for (const runId of ['index', 'Index', 'INDEX']) {
      await expect(removeRun(paths, runId)).rejects.toThrow(`Run not found: ${runId}`);
    }
  });
});

const ledgerStep = oneOf(
  map(array(integer(1, 6), { maxLength: 4 }), (jobIds) => ({ kind: 'save' as const, jobIds })),
  constantFrom({ kind: 'lose the ledger' as const }),
);

describe('seen ledger properties', () => {
  test('whatever order saves and a lost ledger come in, every saved job is known from its first run', async () => {
    await forAll(
      array(ledgerStep, { maxLength: 6 }),
      async (steps) => {
        const paths = await emptyStore();
        const firstRun = new Map<string, string>();
        for (const [day, step] of steps.entries()) {
          if (step.kind === 'lose the ledger') {
            await rm(paths.seenLog, { force: true });
            continue;
          }
          const at = new Date(Date.UTC(2026, 7, day + 1));
          const runId = newRunId(at);
          for (const jobId of step.jobIds) {
            if (!firstRun.has(`unstop:${jobId}`)) firstRun.set(`unstop:${jobId}`, runId);
          }
          await saveRun(paths, runId, output(at.toISOString(), step.jobIds.map(String)));
        }

        expect([...(await knownJobKeys(paths))].sort()).toEqual([...firstRun.keys()].sort());
        const ledger = await readSeen(paths.seenLog);
        for (const [key, runId] of firstRun) expect(ledger.get(key)?.runId).toBe(runId);
      },
      { runs: 40, concurrency: 8 },
    );
  });
});

describe('run file properties', () => {
  test('a run file reads with sources as a list or null, or not at all', async () => {
    const sourceRun = { source: 'unstop', status: 'ok', count: 1, error: null };
    const runFile = oneOf(
      constantFrom(null, 42, 'text', [], {}),
      record({
        meta: optional(
          record({
            query: constantFrom('developer'),
            scrapedAt: constantFrom('2026-08-20T10:00:00.000Z'),
            sources: optional(constantFrom(null, 'linkedin', 3, {}, [], [sourceRun])),
          }),
        ),
        jobs: optional(constantFrom('jobs', {}, [], [{ source: 'unstop', jobId: '1' }])),
      }),
    );
    await forAll(
      runFile,
      async (file) => {
        const paths = await runsIn(file);
        const readable =
          typeof file === 'object' &&
          file !== null &&
          'meta' in file &&
          file.meta !== undefined &&
          Array.isArray(file.jobs);
        let sources: unknown;
        try {
          sources = (await readRun(paths, 'legacy')).meta.sources;
        } catch (error) {
          expect(error).toBeInstanceOf(CliError);
          expect(readable).toBe(false);
          return;
        }
        expect(readable).toBe(true);
        expect(sources === null || Array.isArray(sources)).toBe(true);
      },
      { runs: 60 },
    );
  });
});

describe('run index properties', () => {
  test('no casing of the index file name reads, lists or removes as a run', async () => {
    const casing = map(integer(0, 31), (mask) =>
      Array.from('index', (char, i) => ((mask >> i) & 1 ? char.toUpperCase() : char)).join(''),
    );
    await forAll(
      casing,
      async (runId) => {
        const paths = await runsIn(legacy);
        const file = join(paths.runsDir, `${runId}.json`);
        await writeFile(file, JSON.stringify(legacy), 'utf-8');

        await expect(readRun(paths, runId)).rejects.toBeInstanceOf(CliError);
        await expect(removeRun(paths, runId)).rejects.toBeInstanceOf(CliError);
        expect(existsSync(file)).toBe(true);
        expect((await listRuns(paths)).map((run) => run.runId)).toEqual(['legacy']);
      },
      { runs: 32 },
    );
  });
});

const SPELLINGS = {
  plain: (json: string) => json,
  'escaped slashes': (json: string) => json.replaceAll('/', '\\/'),
  'escaped non-ASCII': (json: string) =>
    json.replace(
      /[\u0080-\uffff]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
    ),
};

async function runSpelled(jobIds: string[], spelling: keyof typeof SPELLINGS): Promise<AppPaths> {
  const paths = await runsIn(legacy);
  const file = { ...legacy, jobs: jobIds.map((jobId) => ({ source: 'unstop', jobId })) };
  await writeFile(join(paths.runsDir, 'legacy.json'), SPELLINGS[spelling](JSON.stringify(file)));
  return paths;
}

describe('reading a run only when it may hold a job', () => {
  test('never skips a run holding the id, however the file spells it', async () => {
    const jobId = string(
      constantFrom('4', '2', 'a', '/', '\u00e9', '"', '\\', '\u0007', '\u{1f600}'),
      {
        minLength: 1,
        maxLength: 3,
      },
    );
    await forAll(
      record({
        jobIds: array(jobId, { minLength: 1, maxLength: 4 }),
        spelling: constantFrom('plain', 'escaped slashes', 'escaped non-ASCII'),
      }),
      async ({ jobIds, spelling }) => {
        const paths = await runSpelled(jobIds, spelling);
        for (const id of jobIds) {
          const runs = await readRunsThatMayHold(paths, ['legacy'], id);
          expect(runs.map(({ output }) => output.jobs.map((job) => job.jobId))).toEqual([jobIds]);
        }
      },
      { runs: 80 },
    );
  });

  test('reads more runs than it has readers and keeps their order', async () => {
    const paths = await runsIn(legacy);
    const runIds = Array.from({ length: 70 }, (_, i) => `run-${String(i).padStart(2, '0')}`);
    for (const [i, runId] of runIds.entries()) {
      const jobs = i % 3 === 0 ? [] : [{ source: 'unstop', jobId: '7' }];
      await writeFile(join(paths.runsDir, `${runId}.json`), JSON.stringify({ ...legacy, jobs }));
    }
    const newestFirst = runIds.toReversed();
    const found = await readRunsThatMayHold(paths, newestFirst, '7');
    expect(found.map(({ runId }) => runId)).toEqual(
      newestFirst.filter((runId) => Number(runId.slice(4)) % 3 !== 0),
    );
  });

  test('skips a run that never names the id', async () => {
    const paths = await runSpelled(['42', '4210'], 'plain');
    expect(await readRunsThatMayHold(paths, ['legacy'], '421')).toEqual([]);
  });

  test('fails like readRun on a missing run or a corrupt one that names the id', async () => {
    const paths = await runsIn(legacy);
    await writeFile(join(paths.runsDir, 'corrupt.json'), '{"jobs": [{"jobId": "1"', 'utf-8');
    await expect(readRunsThatMayHold(paths, ['missing'], '1')).rejects.toThrow('Run not found');
    await expect(readRunsThatMayHold(paths, ['corrupt'], '1')).rejects.toThrow('Run not found');
  });
});

describe('the job index', () => {
  const jobIndex = (paths: AppPaths) => join(paths.runsDir, 'jobs.index');

  interface IndexFile {
    version: number;
    runs: Record<string, { mtimeNs: string; size: number; jobIds: string[] }>;
  }

  async function readIndexFile(paths: AppPaths): Promise<IndexFile> {
    return JSON.parse(await readFile(jobIndex(paths), 'utf-8')) as IndexFile;
  }

  async function indexedJobIds(paths: AppPaths): Promise<Record<string, string[]>> {
    const { runs } = await readIndexFile(paths);
    return Object.fromEntries(Object.entries(runs).map(([runId, run]) => [runId, run.jobIds]));
  }

  test('trusts a saved run entry and skips the file while the file is unchanged', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    const file = await readIndexFile(paths);
    const run = file.runs['run-1'];
    if (!run) throw new Error('run-1 is not indexed');
    file.runs['run-1'] = { ...run, jobIds: [] };
    await writeFile(jobIndex(paths), JSON.stringify(file), 'utf-8');

    expect(await readRunsThatMayHold(paths, ['run-1'], '1')).toEqual([]);
  });

  test('reads a run file again once it is overwritten outside saveRun', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    await writeFile(
      join(paths.runsDir, 'run-1.json'),
      JSON.stringify(output('2026-08-02T00:00:00.000Z', ['2', '3'])),
      'utf-8',
    );

    const found = await readRunsThatMayHold(paths, ['run-1'], '2');
    expect(found.map(({ runId }) => runId)).toEqual(['run-1']);
    expect(await indexedJobIds(paths)).toEqual({ 'run-1': ['2', '3'] });
  });

  test('listing runs indexes the files it had to read', async () => {
    const paths = await runsIn(legacy);
    await listRuns(paths);
    expect(await indexedJobIds(paths)).toEqual({ legacy: ['1'] });
  });

  test('listing runs drops runs deleted by hand', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    await saveRun(paths, 'run-2', output('2026-08-02T00:00:00.000Z', ['2']));
    await rm(join(paths.runsDir, 'run-2.json'));

    await listRuns(paths);
    expect(await indexedJobIds(paths)).toEqual({ 'run-1': ['1'] });
  });

  test('a removed run leaves the index, so a new file under its id is read', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    await removeRun(paths, 'run-1');
    await writeFile(
      join(paths.runsDir, 'run-1.json'),
      JSON.stringify(output('2026-08-02T00:00:00.000Z', ['2'])),
      'utf-8',
    );

    const found = await readRunsThatMayHold(paths, ['run-1'], '2');
    expect(found.map(({ runId }) => runId)).toEqual(['run-1']);
  });

  test('a corrupt or missing index falls back to reading every run', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    for (const damage of [
      () => writeFile(jobIndex(paths), 'not json', 'utf-8'),
      () => writeFile(jobIndex(paths), JSON.stringify({ version: 2, runs: { 'run-1': 7 } })),
      () => rm(jobIndex(paths)),
    ]) {
      await damage();
      const found = await readRunsThatMayHold(paths, ['run-1'], '1');
      expect(found.map(({ runId }) => runId)).toEqual(['run-1']);
    }
  });

  test('is not a run to list', async () => {
    const paths = await emptyStore();
    await saveRun(paths, 'run-1', output('2026-08-01T00:00:00.000Z', ['1']));
    expect(existsSync(jobIndex(paths))).toBe(true);
    expect((await listRuns(paths)).map((run) => run.runId)).toEqual(['run-1']);
  });
});
