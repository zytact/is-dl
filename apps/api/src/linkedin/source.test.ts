import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { CliError } from '../errors.ts';
import type { JobListing, LinkedInOptions, SearchQuery } from '../types.ts';
import type { JobCardFacts } from './search.ts';
import { linkedinSource } from './source.ts';

const mocks = vi.hoisted(() => ({
  assertSignedIn: vi.fn(),
  getJobCards: vi.fn(),
  clickJobCard: vi.fn(),
  extractJobDetailsFromView: vi.fn(),
  goToNextPage: vi.fn(),
  getPaginationInfo: vi.fn(),
  openBrowser: vi.fn(),
}));

vi.mock('./search.ts', () => ({
  assertSignedIn: mocks.assertSignedIn,
  getJobCards: mocks.getJobCards,
  clickJobCard: mocks.clickJobCard,
  goToNextPage: mocks.goToNextPage,
  getPaginationInfo: mocks.getPaginationInfo,
}));

vi.mock('./job.ts', () => ({
  DESCRIPTION_SELECTOR: 'description-hook',
  extractJobDetailsFromView: mocks.extractJobDetailsFromView,
}));

vi.mock('./browser.ts', () => ({
  openBrowser: mocks.openBrowser,
}));

const options: LinkedInOptions = {
  timeout: 1000,
  browser: { kind: 'launch', sessionFile: '/tmp/session.json', headless: true },
  debugDir: '/tmp/debug',
};

const query: SearchQuery = { keywords: 'developer', location: '', limit: 2 };

/** Fake timers so the rate-limit sleep between jobs does not stall the test. */
async function run(
  overrides: Partial<SearchQuery> = {},
): Promise<{ jobs: JobListing[]; logs: string[] }> {
  const logs: string[] = [];
  vi.useFakeTimers();
  const pending = linkedinSource(options).run(
    { ...query, ...overrides },
    { onLog: (msg) => logs.push(msg) },
  );
  // A run that fails rejects while the timers advance, before anything awaits it.
  pending.catch(() => {});
  await vi.advanceTimersByTimeAsync(60000);
  return { jobs: await pending, logs };
}

afterEach(() => {
  vi.useRealTimers();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

/**
 * The job the detail pane yields, identified by the card that was clicked. A
 * card with no id still yields one, read from the URL.
 */
function detailsFrom(cardIds: (string | null)[]): void {
  detailsFromCards(cardIds.map((id) => ({ id, company: null })));
}

function detailsFromCards(cards: JobCardFacts[], paneCompanies: Record<string, string> = {}): void {
  mocks.openBrowser.mockResolvedValue({
    page: { goto: vi.fn(), screenshot: vi.fn() },
    close: vi.fn(),
  });
  mocks.getPaginationInfo.mockResolvedValue(null);
  mocks.goToNextPage.mockResolvedValue(false);
  mocks.getJobCards.mockResolvedValue(cards);
  mocks.extractJobDetailsFromView.mockImplementation((_page: unknown, index: number) =>
    Promise.resolve({
      source: 'linkedin',
      jobId: cards[index]?.id ?? 'from-url',
      companyName: paneCompanies[cards[index]?.id ?? ''] ?? cards[index]?.company,
      descriptionText: 'About the job',
    } as JobListing),
  );
}

describe('linkedin card processing', () => {
  test('opens every card when nothing is known', async () => {
    detailsFrom(['1', '2']);

    const { jobs } = await run();

    expect(jobs.map((job) => job.jobId)).toEqual(['1', '2']);
    expect(mocks.clickJobCard).toHaveBeenCalledTimes(2);
  });

  test('never opens a card an earlier run already showed', async () => {
    detailsFrom(['1', '2', '3']);

    const { jobs, logs } = await run({
      known: { has: (_source, jobId) => jobId === '1' || jobId === '2' },
    });

    expect(jobs.map((job) => job.jobId)).toEqual(['3']);
    expect(mocks.clickJobCard).toHaveBeenCalledTimes(1);
    expect(mocks.clickJobCard).toHaveBeenCalledWith(expect.anything(), 2, expect.anything(), '3');
    expect(logs).toContain('Skipped 2 already seen or applied to.');
  });

  test('a skipped card does not use up the limit', async () => {
    detailsFrom(['1', '2', '3']);

    const { jobs } = await run({ known: { has: (_source, jobId) => jobId === '1' } });

    expect(jobs.map((job) => job.jobId)).toEqual(['2', '3']);
  });

  test('opens a card whose id could not be read, and lets triage catch it later', async () => {
    detailsFrom([null, '2']);

    const { jobs } = await run({ known: { has: () => true } });

    expect(jobs.map((job) => job.jobId)).toEqual(['from-url']);
    expect(mocks.clickJobCard).toHaveBeenCalledTimes(1);
  });

  test('never opens a card from a blocked company, and it does not use up the limit', async () => {
    detailsFromCards([
      { id: '1', company: 'Mill' },
      { id: '2', company: 'Acme' },
      { id: '3', company: 'Mill' },
      { id: '4', company: 'Globex' },
    ]);

    const { jobs, logs } = await run({ blocked: { has: (company) => company === 'Mill' } });

    expect(jobs.map((job) => job.jobId)).toEqual(['2', '4']);
    expect(mocks.clickJobCard).toHaveBeenCalledTimes(2);
    expect(logs).toContain('Skipped 2 from blocked companies: Mill.');
  });

  test('drops a blocked company the card did not name, without using up the limit', async () => {
    detailsFromCards(
      [
        { id: '1', company: null },
        { id: '2', company: null },
        { id: '3', company: null },
        { id: '4', company: null },
        { id: '5', company: null },
      ],
      { '1': 'Mill', '2': 'Mill', '3': 'Acme', '4': 'Globex', '5': 'Initech' },
    );

    const { jobs, logs } = await run({ blocked: { has: (company) => company === 'Mill' } });

    expect(jobs.map((job) => job.jobId)).toEqual(['3', '4']);
    expect(logs).toContain('Skipped 2 from blocked companies: Mill.');
  });

  test('a card that fails to open does not use up the limit either', async () => {
    detailsFrom(['1', '2', '3']);
    mocks.clickJobCard.mockRejectedValueOnce(new Error('detached'));

    const { jobs } = await run();

    expect(jobs.map((job) => job.jobId)).toEqual(['2', '3']);
  });

  test('leaves out a job whose detail pane never loaded', async () => {
    detailsFrom(['1', '2', '3']);
    mocks.extractJobDetailsFromView.mockRejectedValueOnce(new Error('did not load'));

    const { jobs, logs } = await run();

    expect(jobs.map((job) => job.jobId)).toEqual(['2', '3']);
    expect(logs).toContain('Error processing job 1: did not load');
  });

  test('fails naming the hook when no listing has a description', async () => {
    detailsFrom(['1', '2']);
    mocks.extractJobDetailsFromView.mockImplementation(() =>
      Promise.resolve({ source: 'linkedin', jobId: '1', descriptionText: null } as JobListing),
    );

    await expect(run()).rejects.toThrow(/description-hook/);
  });

  test('keeps a run where only some listings lack a description', async () => {
    detailsFrom(['1', '2']);
    mocks.extractJobDetailsFromView.mockResolvedValueOnce({
      source: 'linkedin',
      jobId: '1',
      descriptionText: null,
    } as JobListing);

    const { jobs } = await run();

    expect(jobs.map((job) => job.jobId)).toEqual(['1', '2']);
  });

  test('stops rather than walking every page when nothing can be extracted', async () => {
    // What a DOM change looks like: cards are found, none of them open.
    detailsFrom(Array.from({ length: 40 }, (_, i) => String(i + 1)));
    mocks.clickJobCard.mockRejectedValue(new Error('detached'));
    mocks.goToNextPage.mockResolvedValue(true);

    const { jobs, logs } = await run({ limit: 25 });

    expect(jobs).toEqual([]);
    expect(mocks.clickJobCard).toHaveBeenCalledTimes(5);
    expect(logs).toContain('Giving up after 5 jobs in a row failed to open.');
  });

  test('a session revoked mid-run ends it with AUTH_REQUIRED, not a run of failed jobs', async () => {
    detailsFrom(['1', '2', '3']);
    mocks.clickJobCard.mockRejectedValue(new Error('detail pane never loaded'));
    mocks.assertSignedIn.mockRejectedValue(new CliError('AUTH_REQUIRED', 'signed out'));

    await expect(run()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(mocks.clickJobCard).toHaveBeenCalledTimes(1);
  });
});
