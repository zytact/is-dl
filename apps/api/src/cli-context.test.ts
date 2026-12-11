import { tmpdir } from 'node:os';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { buildCtx, type GlobalValues } from './cli-context.ts';
import { resolvePaths } from './paths.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

async function stderrOf(values: GlobalValues): Promise<string> {
  const ctx = await buildCtx(
    {
      paths: resolvePaths({}, tmpdir(), 'linux'),
      cwd: tmpdir(),
      env: {},
      signal: new AbortController().signal,
    },
    { ...values, 'no-config': true },
  );
  let err = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    err += String(chunk);
    return true;
  });
  ctx.log('progress');
  ctx.debug('detail');
  return err;
}

test.each([
  { values: {}, stderr: 'progress\n' },
  { values: { json: true }, stderr: '' },
  { values: { json: true, verbose: true }, stderr: 'progress\ndetail\n' },
  { values: { quiet: true }, stderr: '' },
  { values: { verbose: true }, stderr: 'progress\ndetail\n' },
])('$values writes $stderr to stderr', async ({ values, stderr }) => {
  expect(await stderrOf(values)).toBe(stderr);
});
