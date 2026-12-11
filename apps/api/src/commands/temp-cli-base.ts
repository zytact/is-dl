import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliBase } from '../cli-context.ts';
import { resolvePaths } from '../paths.ts';

export async function tempCliBase(name: string): Promise<CliBase> {
  const home = await mkdtemp(join(tmpdir(), `is-dl-${name}-`));
  const env = {
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    XDG_CACHE_HOME: join(home, 'cache'),
  } satisfies NodeJS.ProcessEnv;

  return {
    paths: resolvePaths(env, home, 'linux'),
    cwd: home,
    env,
    signal: new AbortController().signal,
  };
}
