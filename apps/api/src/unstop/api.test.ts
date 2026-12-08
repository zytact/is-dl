import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { fetchPage } from './api.ts';

function respondWith(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(body)),
  );
}

const read = () => fetchPage({ opportunity: 'jobs' }, 1);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unstop search page', () => {
  test('reads the rows and the paging counts', async () => {
    respondWith({
      data: {
        data: [{ id: 7, title: 'Engineer', organisation: { name: 'Acme' }, locations: [] }],
        current_page: 2,
        last_page: 5,
        total: 410,
      },
    });

    expect(await read()).toEqual({
      items: [{ id: 7, title: 'Engineer', organisation: { name: 'Acme' }, locations: [] }],
      currentPage: 2,
      lastPage: 5,
      total: 410,
    });
  });

  test('falls back to one page of what it read when the counts are missing', async () => {
    respondWith({ data: { data: [{ id: 7, title: 'Engineer' }] } });

    expect(await read()).toMatchObject({ currentPage: 1, lastPage: 1, total: 1 });
  });

  test.each([
    ['no list', { data: {} }],
    ['no payload', { error: 'gone' }],
    ['a row without an id', { data: { data: [{ title: 'Engineer' }] } }],
    [
      'a row whose locations are not a list',
      { data: { data: [{ id: 7, title: 'Engineer', locations: 'Pune' }] } },
    ],
  ])('a changed payload fails with the format error: %s', async (_name, body) => {
    respondWith(body);

    await expect(read()).rejects.toThrow('Unstop may have changed its page format');
  });
});
