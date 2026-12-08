import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildCtx, type CliBase } from '../cli-context.ts';
import {
  camel,
  parseField,
  resolveSearch,
  SEARCH_FIELDS,
  type SearchLayer,
  searchLayer,
} from '../config.ts';
import { CliError } from '../errors.ts';
import { migrateLegacySession } from '../linkedin/browser.ts';
import { newRunId, saveRun, writeRunTo } from '../runs.ts';
import { search } from '../search.ts';
import { GLOBAL_OPTIONS, usage } from './shared.ts';

const SEARCH_OPTIONS = {
  keywords: { type: 'string', short: 'k' },
  profile: { type: 'string', short: 'p' },
  location: { type: 'string', short: 'l' },
  limit: { type: 'string' },
  'experience-level': { type: 'string' },
  'job-type': { type: 'string' },
  'posted-within': { type: 'string' },
  'blocked-companies': { type: 'string' },
  'remote-only': { type: 'boolean' },
  'no-remote-only': { type: 'boolean' },
  out: { type: 'string', short: 'o' },
  headless: { type: 'boolean' },
  'no-headless': { type: 'boolean' },
  cdp: { type: 'string' },
  debug: { type: 'boolean' },
  'no-debug': { type: 'boolean' },
  timeout: { type: 'string' },
  'exclude-unpaid': { type: 'boolean' },
  'exclude-applied': { type: 'boolean' },
  'exclude-seen': { type: 'boolean' },
  source: { type: 'string', short: 's' },
  'unstop-opportunity': { type: 'string' },
  'unstop-roles': { type: 'string' },
  'ycombinator-roles': { type: 'string' },
  'ycombinator-max-experience': { type: 'string' },
  'ycombinator-skip-us-only': { type: 'boolean' },
  'no-ycombinator-skip-us-only': { type: 'boolean' },
  'wellfound-roles': { type: 'string' },
  'wellfound-max-experience': { type: 'string' },
} as const;

type FlagValues = Record<string, string | boolean | undefined>;

function toggle(values: FlagValues, flag: string): boolean | undefined {
  if (values[`no-${flag}`]) return false;
  if (values[flag]) return true;
  return undefined;
}

/** Each search flag is its config key, except `--out` and `--source`, and a boolean also has a `--no-` form. */
function flagLayer(values: FlagValues): SearchLayer {
  const fields: Record<string, unknown> = { debug: toggle(values, 'debug') };
  for (const [key, type] of Object.entries(SEARCH_FIELDS)) {
    const flag = key === 'out-dir' ? 'out' : key === 'sources' ? 'source' : key;
    const raw = values[flag];
    if (type === 'boolean') fields[camel(key)] = toggle(values, flag);
    else if (typeof raw === 'string')
      fields[camel(key)] = parseField(type, raw, `--${flag}`, 'USAGE');
  }
  return searchLayer(fields);
}

export async function searchCommand(base: CliBase, argv: string[]): Promise<void> {
  const { values } = usage(() =>
    parseArgs({ args: argv, options: { ...GLOBAL_OPTIONS, ...SEARCH_OPTIONS } }),
  );

  const ctx = await buildCtx(base, values);
  const flags = flagLayer(values);

  const profile = values.profile ?? ctx.env.IS_DL_PROFILE;
  const settings = resolveSearch({ config: ctx.config, env: ctx.env, flags, profile });

  if (!settings.keywords) {
    throw new CliError('USAGE', 'Missing --keywords. Pass -k "..." or --profile <name>.');
  }
  if (!settings.headless && !process.stdin.isTTY) {
    throw new CliError('USAGE', '--no-headless needs an interactive terminal.');
  }

  if (settings.sources.includes('linkedin') && !settings.cdp) {
    await migrateLegacySession(ctx.paths.sessionFile, ctx.cwd, ctx.log);
  }

  const output = await search(
    ctx.paths,
    settings,
    {
      excludeUnpaid: values['exclude-unpaid'] ?? false,
      excludeApplied: values['exclude-applied'] ?? false,
      excludeSeen: values['exclude-seen'] ?? false,
    },
    ctx.log,
    base.signal,
  );

  const runId = newRunId();
  const outDir = settings.outDir;

  if (outDir === '-') {
    ctx.emit(JSON.stringify(output, null, 2), () => ({ ok: true, runId, path: null, ...output }));
    return;
  }

  const path = outDir
    ? await writeRunTo(resolve(ctx.cwd, outDir), runId, output)
    : await saveRun(ctx.paths, runId, output);

  ctx.emit(`${output.jobs.length} jobs written to ${path}`, () => ({
    ok: true,
    runId,
    path,
    ...output,
  }));
}
