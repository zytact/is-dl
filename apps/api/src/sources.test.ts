import { describe, expect, test } from 'vite-plus/test';
import { emptyAiAgentSignals } from './ai-agent-detector.ts';
import { CliError } from './errors.ts';
import { emptyPay } from './pay.ts';
import { constantFrom, forAll, integer, map, oneOf, optional, record } from './property.ts';
import { runSources, type SourceRunner, sourceGate } from './sources.ts';
import { JOB_SOURCES, type JobListing, type JobSource, type SearchQuery } from './types.ts';

const query: SearchQuery = {
  keywords: 'developer',
  location: '',
  limit: 5,
  known: { has: () => false },
  blocked: { has: () => false },
};

function runner(source: JobSource, run: SourceRunner['run']): SourceRunner {
  return { source, run };
}

const empty = (source: JobSource) => runner(source, async () => []);

function throwing(source: JobSource, error: unknown): SourceRunner {
  return runner(source, async () => {
    throw error;
  });
}

function search(runners: SourceRunner[], signal?: AbortSignal) {
  return runSources(query, runners, { filters: {}, onLog: () => {}, signal });
}

describe('runSources', () => {
  test('an error that mentions an abort fails only its own source', async () => {
    const output = await search([
      throwing('linkedin', new Error('page.goto: net::ERR_ABORTED at https://www.linkedin.com')),
      empty('unstop'),
    ]);

    expect(output.meta.sources).toEqual([
      {
        source: 'linkedin',
        status: 'failed',
        count: 0,
        error: 'page.goto: net::ERR_ABORTED at https://www.linkedin.com',
      },
      { source: 'unstop', status: 'ok', count: 0, error: null },
    ]);
  });

  test('a source that throws a falsy value is reported as failed', async () => {
    const output = await search([throwing('linkedin', undefined), empty('unstop')]);

    expect(output.meta.sources?.[0]).toMatchObject({ source: 'linkedin', status: 'failed' });
  });

  test('a user abort ends the whole search, whatever the error says', async () => {
    const controller = new AbortController();
    const failing = runner('linkedin', async () => {
      controller.abort();
      throw new Error('Target page, context or browser has been closed');
    });

    await expect(search([failing, empty('unstop')], controller.signal)).rejects.toThrow(
      'Target page, context or browser has been closed',
    );
  });
});

const failureMessage = constantFrom(
  'page.goto: net::ERR_ABORTED',
  'AbortError: upstream aborted the request',
  'Target page, context or browser has been closed',
  'Request timed out',
);

const outcome = oneOf(
  map(integer(0, 3), (count) => ({ ok: true as const, count })),
  map(failureMessage, (message) => ({ ok: false as const, message })),
);

function listings(source: JobSource, count: number): JobListing[] {
  return Array.from(
    { length: count },
    (_, i) =>
      ({
        source,
        jobId: String(i),
        postedAtIso: null,
        aiAgentSignals: emptyAiAgentSignals(),
        pay: emptyPay(),
      }) as JobListing,
  );
}

describe('sourceGate', () => {
  test('skips known jobs and blocked companies, and reports each once', () => {
    const gate = sourceGate(
      {
        ...query,
        known: { has: (source, jobId) => source === 'unstop' && jobId === '1' },
        blocked: { has: (company) => company === 'Mill' },
      },
      'unstop',
    );

    const kept = [
      ['1', 'Acme'],
      ['2', 'Mill'],
      ['3', 'Mill'],
      [null, 'Acme'],
      ['4', null],
    ].filter(([id, company]) => !gate.skip(id ?? null, company ?? null));
    const logs: string[] = [];
    gate.report((msg) => logs.push(msg));

    expect(kept).toEqual([
      [null, 'Acme'],
      ['4', null],
    ]);
    expect(logs).toEqual([
      'Skipped 1 already seen or applied to.',
      'Skipped 2 from blocked companies: Mill.',
    ]);
  });

  test('reports nothing when it skipped nothing', () => {
    const gate = sourceGate(query, 'linkedin');
    const logs: string[] = [];

    expect(gate.skip('1', 'Acme')).toBe(false);
    gate.report((msg) => logs.push(msg));

    expect(logs).toEqual([]);
  });
});

describe('runSources properties', () => {
  test('the signal alone decides an abort, and every other failure stays with its source', async () => {
    const plan = record({
      linkedin: optional(outcome),
      unstop: optional(outcome),
      ycombinator: optional(outcome),
      wellfound: optional(outcome),
      aborter: optional(constantFrom(...JOB_SOURCES)),
    });
    await forAll(plan, async (plan) => {
      const controller = new AbortController();
      const planned = JOB_SOURCES.flatMap((source) => {
        const result = plan[source];
        return result ? [{ source, result }] : [];
      });
      const runners = planned.map(({ source, result }) =>
        runner(source, async () => {
          if (source === plan.aborter) {
            controller.abort();
            throw new Error(result.ok ? 'Request timed out' : result.message);
          }
          if (!result.ok) throw new Error(result.message);
          return listings(source, result.count);
        }),
      );
      const aborted = planned.some(({ source }) => source === plan.aborter);
      const anyOk = planned.some(({ result }) => result.ok);

      const settled = search(runners, controller.signal).then(
        (output) => ({ ok: true as const, output }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const result = await settled;

      if (aborted || !anyOk) {
        expect(result.ok).toBe(false);
        if (!aborted && planned.length > 1 && !result.ok) {
          expect(result.error).toBeInstanceOf(CliError);
          expect(String(result.error)).toContain('Every source failed.');
        }
        return;
      }
      if (!result.ok) throw result.error;
      expect(result.output.meta.sources).toEqual(
        planned.map(({ source, result }) =>
          result.ok
            ? { source, status: 'ok', count: result.count, error: null }
            : { source, status: 'failed', count: 0, error: result.message },
        ),
      );
      expect(result.output.jobs).toHaveLength(
        planned.reduce((sum, { result }) => sum + (result.ok ? result.count : 0), 0),
      );
    });
  });
});
