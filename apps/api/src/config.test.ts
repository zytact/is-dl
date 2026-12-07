import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vite-plus/test';
import {
  coerceConfigValue,
  DEFAULT_SEARCH,
  type LoadedConfig,
  loadConfig,
  parseConfigLayer,
  resolveResumeDir,
  resolveSearch,
  resolveServe,
} from './config.ts';
import { CliError } from './errors.ts';

const empty: LoadedConfig = { file: null, base: {}, profiles: {}, serve: {}, resume: {} };

let root = '';
let userConfigFile = '';
let projectDir = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'is-dl-config-'));
  userConfigFile = join(root, 'user', 'config.toml');
  projectDir = join(root, 'project', 'nested');
  await mkdir(join(root, 'user'), { recursive: true });
  await mkdir(projectDir, { recursive: true });
});

async function writeUser(text: string) {
  await writeFile(userConfigFile, text, 'utf-8');
}

async function writeProject(text: string) {
  await writeFile(join(root, 'project', '.is-dl.toml'), text, 'utf-8');
}

describe('config precedence', () => {
  test('project config overrides the user config per key', async () => {
    await writeUser('location = "India"\nlimit = 50\n');
    await writeProject('limit = 10\n');

    const config = await loadConfig({ cwd: projectDir, userConfigFile });
    const settings = resolveSearch({ config, env: {}, flags: { keywords: 'x' } });

    expect(settings.limit).toBe(10);
    expect(settings.location).toBe('India');
  });

  test('sources default to every board and follow the precedence chain', async () => {
    await writeUser('sources = ["linkedin"]\n');
    const config = await loadConfig({ cwd: root, userConfigFile });

    expect(resolveSearch({ config: empty, env: {}, flags: {} }).sources).toEqual([
      'linkedin',
      'unstop',
      'ycombinator',
      'wellfound',
    ]);
    expect(resolveSearch({ config, env: {}, flags: {} }).sources).toEqual(['linkedin']);
    expect(resolveSearch({ config, env: { IS_DL_SOURCES: 'unstop' }, flags: {} }).sources).toEqual([
      'unstop',
    ]);
    expect(
      resolveSearch({
        config,
        env: { IS_DL_SOURCES: 'unstop' },
        flags: { sources: ['unstop', 'linkedin', 'unstop'] },
      }).sources,
    ).toEqual(['unstop', 'linkedin']);
  });

  test('a Y Combinator role has to be a role page slug', () => {
    const roles = (ycombinatorRoles: string[]) =>
      resolveSearch({ config: empty, env: {}, flags: { ycombinatorRoles } }).ycombinatorRoles;

    expect(roles(['designer', 'product-manager'])).toEqual(['designer', 'product-manager']);
    expect(() => roles(['../companies'])).toThrow('Unknown Y Combinator role "../companies"');
    expect(() => roles([])).toThrow('Y Combinator needs at least one role');
  });

  test('a Wellfound role has to be a role page slug', () => {
    const roles = (wellfoundRoles: string[]) =>
      resolveSearch({ config: empty, env: {}, flags: { wellfoundRoles } }).wellfoundRoles;

    expect(roles(['frontend-engineer'])).toEqual(['frontend-engineer']);
    expect(() => roles(['../jobs'])).toThrow('Unknown Wellfound role "../jobs"');
    expect(() => roles([])).toThrow('Wellfound needs at least one role');
  });

  test('an unknown source name is a config error', () => {
    expect(() =>
      resolveSearch({ config: empty, env: { IS_DL_SOURCES: 'indeed' }, flags: {} }),
    ).toThrow(CliError);
  });

  test('profile beats top-level config, env beats profile, flags beat env', async () => {
    await writeUser(
      'limit = 50\nlocation = "India"\n\n[profiles.fe]\nkeywords = "frontend"\nlimit = 40\nlocation = "Remote"\n',
    );
    const config = await loadConfig({ cwd: root, userConfigFile });

    const fromProfile = resolveSearch({ config, env: {}, flags: {}, profile: 'fe' });
    expect(fromProfile.limit).toBe(40);
    expect(fromProfile.keywords).toBe('frontend');

    const withEnv = resolveSearch({ config, env: { IS_DL_LIMIT: '5' }, flags: {}, profile: 'fe' });
    expect(withEnv.limit).toBe(5);

    const withFlag = resolveSearch({
      config,
      env: { IS_DL_LIMIT: '5' },
      flags: { limit: 3 },
      profile: 'fe',
    });
    expect(withFlag.limit).toBe(3);
    expect(withFlag.location).toBe('Remote');
  });

  test('blocked companies come from config, and an empty flag clears them for one search', async () => {
    await writeUser('blocked-companies = ["Mill", "UM IT"]\n');
    const config = await loadConfig({ cwd: root, userConfigFile });

    expect(resolveSearch({ config, env: {}, flags: {} }).blockedCompanies).toEqual([
      'Mill',
      'UM IT',
    ]);
    expect(
      resolveSearch({ config, env: {}, flags: { blockedCompanies: [] } }).blockedCompanies,
    ).toEqual([]);
  });

  test('--no-config ignores every file', async () => {
    await writeUser('location = "Mars"\n');
    await writeProject('limit = 7\n');
    const config = await loadConfig({ cwd: projectDir, userConfigFile, noConfig: true });
    const settings = resolveSearch({ config, env: {}, flags: {} });

    expect(config.file).toBe(null);
    expect(settings.limit).toBe(DEFAULT_SEARCH.limit);
    expect(settings.location).toBe(DEFAULT_SEARCH.location);
  });

  test('an explicit path wins and must exist', async () => {
    await writeUser('limit = 50\n');
    const explicit = join(root, 'explicit.toml');
    await writeFile(explicit, 'limit = 7\n', 'utf-8');

    const config = await loadConfig({ cwd: root, userConfigFile, explicitPath: explicit });
    expect(resolveSearch({ config, env: {}, flags: {} }).limit).toBe(7);

    await expect(
      loadConfig({ cwd: root, userConfigFile, explicitPath: join(root, 'missing.toml') }),
    ).rejects.toThrow(CliError);
  });
});

describe('config validation', () => {
  test('rejects unknown keys', () => {
    expect(() => parseConfigLayer('nope = 1\n', 'test')).toThrow(/Unknown config key "nope"/);
  });

  test('rejects top-level keywords but allows it in a profile', () => {
    expect(() => parseConfigLayer('keywords = "x"\n', 'test')).toThrow(/only allowed inside/);
    expect(parseConfigLayer('[profiles.a]\nkeywords = "x"\n', 'test').profiles.a?.keywords).toBe(
      'x',
    );
  });

  test('rejects a wrongly typed value', () => {
    expect(() => parseConfigLayer('limit = "many"\n', 'test')).toThrow(/must be a number/);
  });

  test('rejects a timeout that is not positive', () => {
    expect(() => resolveSearch({ config: empty, env: {}, flags: { timeout: 0 } })).toThrow(
      '--timeout must be a positive number, got "0".',
    );
  });

  test('a limit has to be a whole number, since it caps how many jobs a source returns', () => {
    expect(() => resolveSearch({ config: empty, env: {}, flags: { limit: 1.5 } })).toThrow(
      '--limit must be a positive whole number, got "1.5".',
    );
  });

  test('a number is written in decimal, not in any form Number() reads', () => {
    for (const raw of ['0x10', '1e3', ' 5', '']) {
      expect(() => coerceConfigValue(['limit'], raw)).toThrow(`"limit" must be a number`);
    }
    expect(() => resolveSearch({ config: empty, env: { IS_DL_LIMIT: '0x10' }, flags: {} })).toThrow(
      'IS_DL_LIMIT must be a number, got "0x10".',
    );
    expect(coerceConfigValue(['wellfound-max-experience'], '-1.5')).toBe(-1.5);
  });

  test('a serve port has to be one a socket can bind', () => {
    for (const port of [0, 1.5, 70000, Number.NaN]) {
      expect(() => resolveServe(empty, {}, { port })).toThrow(
        `--port must be a whole number from 1 to 65535, got "${port}".`,
      );
    }
    expect(resolveServe(empty, { IS_DL_SERVE_PORT: '8080' }, {}).port).toBe(8080);
  });

  test('an unknown profile name is a config error', async () => {
    await writeUser('[profiles.fe]\nkeywords = "x"\n');
    const config = await loadConfig({ cwd: root, userConfigFile });

    expect(() => resolveSearch({ config, env: {}, flags: {}, profile: 'missing' })).toThrow(
      /Available profiles: fe/,
    );
  });
});

const resumeFallback = join('/', 'config', 'is-dl', 'resume');

describe('resume dir resolution', () => {
  test('flag beats env beats config', async () => {
    await writeUser('[resume]\ndir = "/from/config"\n');
    const config = await loadConfig({ cwd: projectDir, userConfigFile });

    const base = { config, cwd: projectDir, fallback: resumeFallback };
    expect(resolveResumeDir({ ...base, env: {} })).toBe('/from/config');
    expect(resolveResumeDir({ ...base, env: { IS_DL_RESUME_DIR: '/from/env' } })).toBe('/from/env');
    expect(
      resolveResumeDir({ ...base, env: { IS_DL_RESUME_DIR: '/from/env' }, flag: '/from/flag' }),
    ).toBe('/from/flag');
  });

  test('an unset resume dir means the config resume dir, not the cwd', async () => {
    const config = await loadConfig({ cwd: projectDir, userConfigFile });
    expect(resolveResumeDir({ config, env: {}, cwd: projectDir, fallback: resumeFallback })).toBe(
      resumeFallback,
    );
  });

  test('a relative dir resolves against cwd', async () => {
    const config = await loadConfig({ cwd: projectDir, userConfigFile });
    expect(
      resolveResumeDir({
        config,
        env: {},
        flag: 'resume',
        cwd: projectDir,
        fallback: resumeFallback,
      }),
    ).toBe(join(projectDir, 'resume'));
  });

  test('an unknown resume key is a config error', async () => {
    await writeUser('[resume]\nfolder = "x"\n');
    await expect(loadConfig({ cwd: projectDir, userConfigFile })).rejects.toThrow(CliError);
  });
});
