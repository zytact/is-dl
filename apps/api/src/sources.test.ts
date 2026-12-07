import { describe, expect, test } from 'vite-plus/test';
import { runSources, type SourceRunner } from './sources.ts';
import type { JobSource, SearchQuery } from './types.ts';

const query: SearchQuery = { keywords: 'developer', location: '', limit: 5 };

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
