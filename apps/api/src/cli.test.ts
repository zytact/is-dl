import { spawnSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ExitCode } from './errors.ts';

const CLI = join(import.meta.dirname, 'cli.ts');

async function isDl(...args: string[]) {
  const home = await mkdtemp(join(tmpdir(), 'is-dl-cli-'));
  return spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args, '--no-config'], {
    cwd: import.meta.dirname,
    encoding: 'utf-8',
    env: {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_STATE_HOME: join(home, 'state'),
      XDG_CACHE_HOME: join(home, 'cache'),
    },
  });
}

test('an error that mentions aborting is not a user abort', async () => {
  const result = await isDl('runs', 'show', 'aborted');

  expect(result.stderr).toBe('error: Run not found: aborted\n');
  expect(result.status).toBe(ExitCode.ERROR);
});

test('runs list rejects a --limit that is not a count', async () => {
  const result = await isDl('runs', 'list', '--limit', 'abc');

  expect(result.stderr).toBe('error: --limit must be a positive whole number, got "abc".\n');
  expect(result.status).toBe(ExitCode.USAGE);
});
