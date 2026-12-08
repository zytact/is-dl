import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { CliError, type ExitCodeName } from './errors.ts';
import { isRecord } from './parse.ts';
import { expandHome } from './paths.ts';
import {
  isJobSource,
  isUnstopOpportunity,
  JOB_SOURCES,
  type JobSource,
  UNSTOP_OPPORTUNITIES,
  type UnstopOpportunity,
} from './types.ts';

const PROJECT_CONFIG_NAME = '.is-dl.toml';

export interface SearchSettings {
  keywords: string;
  /** Which job boards to query. More than one merges into a single result. */
  sources: JobSource[];
  unstopOpportunity: UnstopOpportunity;
  /** Unstop work function slugs, for example "software-development". */
  unstopRoles?: string[];
  /** Y Combinator role page slugs, for example "software-engineer". */
  ycombinatorRoles: string[];
  /** Y Combinator listings asking for more years than this are dropped. */
  ycombinatorMaxExperience?: number;
  /** Drops Y Combinator listings open to US citizens and visa holders only. */
  ycombinatorSkipUsOnly: boolean;
  /** Wellfound role page slugs, for example "software-engineer". */
  wellfoundRoles: string[];
  /** Wellfound listings asking for more years than this are dropped. */
  wellfoundMaxExperience?: number;
  location: string;
  limit: number;
  experienceLevel?: string[];
  jobType?: string[];
  postedWithin?: string;
  /** Companies whose listings every source skips. Matched by `companyBlocklist`. */
  blockedCompanies?: string[];
  remoteOnly: boolean;
  headless: boolean;
  /**
   * A running browser's DevTools endpoint, as a URL or a local port. When set,
   * LinkedIn searches run in that browser's signed-in profile instead of a
   * launched Chromium, and the stored session is not used.
   */
  cdp?: string;
  outDir?: string;
  timeout: number;
  debug: boolean;
}

export interface ResumeSettings {
  /** Where preamble.tex, resume.yaml and variants.yaml live. */
  dir: string;
}

export interface ResolveResumeDirInput {
  config: LoadedConfig;
  env: NodeJS.ProcessEnv;
  flag?: string;
  cwd: string;
  /** Used when nothing overrides it, normally `paths.resumeDir`. */
  fallback: string;
  home?: string;
}

export interface ServeSettings {
  port: number;
  host: string;
}

export type SearchLayer = Partial<SearchSettings>;

export interface ConfigLayer {
  base: SearchLayer;
  profiles: Record<string, SearchLayer>;
  serve: Partial<ServeSettings>;
  resume: Partial<ResumeSettings>;
}

export interface LoadedConfig extends ConfigLayer {
  /** The file the values came from, or null when no config was used. */
  file: string | null;
}

export const DEFAULT_SEARCH: SearchSettings = {
  keywords: '',
  sources: [...JOB_SOURCES],
  unstopOpportunity: 'jobs',
  ycombinatorRoles: ['software-engineer'],
  ycombinatorSkipUsOnly: false,
  wellfoundRoles: ['software-engineer'],
  location: '',
  limit: 50,
  remoteOnly: false,
  headless: true,
  timeout: 30000,
  debug: false,
};

export const DEFAULT_SERVE: ServeSettings = { port: 3000, host: 'localhost' };

type FieldType = 'string' | 'number' | 'boolean' | 'string[]';

export const SEARCH_FIELDS = {
  keywords: 'string',
  location: 'string',
  limit: 'number',
  'experience-level': 'string[]',
  'job-type': 'string[]',
  'posted-within': 'string',
  'blocked-companies': 'string[]',
  'remote-only': 'boolean',
  headless: 'boolean',
  cdp: 'string',
  'out-dir': 'string',
  timeout: 'number',
  sources: 'string[]',
  'unstop-opportunity': 'string',
  'unstop-roles': 'string[]',
  'ycombinator-roles': 'string[]',
  'ycombinator-max-experience': 'number',
  'ycombinator-skip-us-only': 'boolean',
  'wellfound-roles': 'string[]',
  'wellfound-max-experience': 'number',
} as const satisfies Record<string, FieldType>;

type SearchFieldKey = keyof typeof SEARCH_FIELDS;

/**
 * `keywords` as a global default would silently run the wrong search, so only
 * a profile or a flag can set it, never the top level of a file or the env.
 */
const NOT_GLOBAL: ReadonlySet<string> = new Set<SearchFieldKey>(['keywords']);

export function camel(key: string): string {
  return key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

function typeOfValue(value: unknown): FieldType | 'unknown' {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return 'string[]';
  return 'unknown';
}

function readSearchLayer(
  raw: Record<string, unknown>,
  where: string,
  allowKeywords: boolean,
): SearchLayer {
  const layer: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (key === 'profiles' || key === 'serve' || key === 'resume') continue;

    if (!(key in SEARCH_FIELDS)) {
      throw new CliError(
        'CONFIG',
        `Unknown config key "${key}" in ${where}. Known keys: ${Object.keys(SEARCH_FIELDS).join(', ')}`,
      );
    }

    const fieldKey = key as SearchFieldKey;
    if (!allowKeywords && NOT_GLOBAL.has(key)) {
      throw new CliError(
        'CONFIG',
        `"${key}" is only allowed inside a profile, not at the top level of ${where}.`,
      );
    }

    const expected = SEARCH_FIELDS[fieldKey];
    if (typeOfValue(value) !== expected) {
      throw new CliError('CONFIG', `Config key "${key}" in ${where} must be a ${expected}.`);
    }

    layer[camel(key)] = value;
  }

  return searchLayer(layer);
}

/**
 * Every layer passes through here, so a `SearchLayer` only ever holds known
 * sources, each once, and a known Unstop opportunity.
 */
export function searchLayer(fields: Record<string, unknown>): SearchLayer {
  if (Array.isArray(fields.sources)) checkSources(fields.sources);
  const opportunity = fields.unstopOpportunity;
  if (typeof opportunity === 'string' && !isUnstopOpportunity(opportunity)) {
    throw new CliError(
      'CONFIG',
      `Unknown Unstop opportunity "${opportunity}". Use one of: ${UNSTOP_OPPORTUNITIES.join(', ')}`,
    );
  }
  return fields;
}

function readServe(raw: unknown, where: string): Partial<ServeSettings> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) {
    throw new CliError('CONFIG', `"serve" in ${where} must be a table.`);
  }

  const serve: Partial<ServeSettings> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'port' && typeof value === 'number') {
      serve.port = value;
    } else if (key === 'host' && typeof value === 'string') {
      serve.host = value;
    } else {
      throw new CliError('CONFIG', `Invalid "serve.${key}" in ${where}.`);
    }
  }
  return serve;
}

function readResume(raw: unknown, where: string): Partial<ResumeSettings> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) {
    throw new CliError('CONFIG', `"resume" in ${where} must be a table.`);
  }

  const resume: Partial<ResumeSettings> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'dir' && typeof value === 'string') {
      resume.dir = value;
    } else {
      throw new CliError('CONFIG', `Invalid "resume.${key}" in ${where}.`);
    }
  }
  return resume;
}

function readProfiles(raw: unknown, where: string): Record<string, SearchLayer> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new CliError('CONFIG', `"profiles" in ${where} must be a table.`);

  const profiles: Record<string, SearchLayer> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!isRecord(value)) {
      throw new CliError('CONFIG', `Profile "${name}" in ${where} must be a table.`);
    }
    profiles[name] = readSearchLayer(value, `profile "${name}"`, true);
  }
  return profiles;
}

export function parseConfigLayer(text: string, where: string): ConfigLayer {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError('CONFIG', `Could not parse ${where}: ${message}`);
  }

  if (!isRecord(raw)) throw new CliError('CONFIG', `${where} must be a TOML table.`);

  return {
    base: readSearchLayer(raw, where, false),
    profiles: readProfiles(raw.profiles, where),
    serve: readServe(raw.serve, where),
    resume: readResume(raw.resume, where),
  };
}

function findProjectConfig(startDir: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, PROJECT_CONFIG_NAME);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function readLayer(file: string): Promise<ConfigLayer> {
  const text = await readFile(file, 'utf-8');
  return parseConfigLayer(text, file);
}

export interface LoadConfigOptions {
  cwd: string;
  userConfigFile: string;
  explicitPath?: string;
  noConfig?: boolean;
}

/**
 * User config first, then project config on top. Merging is per key so a project
 * file that sets `limit` keeps `location` from the user file.
 */
export async function loadConfig(options: LoadConfigOptions): Promise<LoadedConfig> {
  const empty: LoadedConfig = { file: null, base: {}, profiles: {}, serve: {}, resume: {} };
  if (options.noConfig) return empty;

  if (options.explicitPath) {
    const file = resolve(options.cwd, options.explicitPath);
    if (!existsSync(file)) {
      throw new CliError('CONFIG', `Config file not found: ${file}`);
    }
    return { file, ...(await readLayer(file)) };
  }

  const files: string[] = [];
  if (existsSync(options.userConfigFile)) files.push(options.userConfigFile);
  const projectFile = findProjectConfig(options.cwd);
  if (projectFile && projectFile !== options.userConfigFile) files.push(projectFile);

  const merged: LoadedConfig = { ...empty };
  for (const file of files) {
    const layer = await readLayer(file);
    merged.file = file;
    merged.base = { ...merged.base, ...layer.base };
    merged.serve = { ...merged.serve, ...layer.serve };
    merged.resume = { ...merged.resume, ...layer.resume };
    for (const [name, profile] of Object.entries(layer.profiles)) {
      merged.profiles[name] = { ...merged.profiles[name], ...profile };
    }
  }
  return merged;
}

function envString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[`IS_DL_${key}`];
  return value && value.trim() ? value : undefined;
}

export function parseDecimal(raw: string): number | undefined {
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

export function requireCount(value: number, flag: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new CliError('USAGE', `${flag} must be a positive whole number, got "${value}".`);
  }
  return value;
}

export function parseNumber(raw: string, label: string, code: ExitCodeName): number {
  const parsed = parseDecimal(raw);
  if (parsed === undefined) throw new CliError(code, `${label} must be a number, got "${raw}".`);
  return parsed;
}

function parseBoolean(raw: string, label: string, code: ExitCodeName): boolean {
  const word = raw.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(word)) return true;
  if (['0', 'false', 'no', 'off'].includes(word)) return false;
  throw new CliError(code, `${label} must be a boolean, got "${raw}".`);
}

/** A comma-joined list, trimmed, with empty items dropped. Every layer writes a list this way. */
export function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export type ConfigValue = string | number | boolean | string[];

/**
 * One field read from text, which is how the env, the CLI and `config set`
 * supply it. `label` is how the caller names the field in an error.
 */
export function parseField(
  type: FieldType,
  raw: string,
  label: string,
  code: ExitCodeName,
): ConfigValue {
  switch (type) {
    case 'number':
      return parseNumber(raw, label, code);
    case 'boolean':
      return parseBoolean(raw, label, code);
    case 'string[]':
      return splitList(raw);
    case 'string':
      return raw;
  }
}

function compact<T extends object>(layer: T): T {
  return Object.fromEntries(Object.entries(layer).filter(([, v]) => v !== undefined)) as T;
}

/** `IS_DL_` and the config key in upper snake case, as in `IS_DL_REMOTE_ONLY`. */
function envSearchLayer(env: NodeJS.ProcessEnv): SearchLayer {
  const fields: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(SEARCH_FIELDS)) {
    if (NOT_GLOBAL.has(key)) continue;
    const name = key.toUpperCase().replaceAll('-', '_');
    const raw = envString(env, name);
    if (raw !== undefined) fields[camel(key)] = parseField(type, raw, `IS_DL_${name}`, 'CONFIG');
  }
  return searchLayer(fields);
}

function envServeLayer(env: NodeJS.ProcessEnv): Partial<ServeSettings> {
  const port = envString(env, 'SERVE_PORT');
  return compact({
    port: port === undefined ? undefined : parseNumber(port, 'IS_DL_SERVE_PORT', 'CONFIG'),
    host: envString(env, 'SERVE_HOST'),
  });
}

/** `cdp` for a command that runs no search, such as doctor: flag over env over config. */
export function resolveCdp(
  config: LoadedConfig,
  env: NodeJS.ProcessEnv,
  flag?: string,
): string | undefined {
  return flag ?? envString(env, 'CDP') ?? config.base.cdp;
}

export function resolveResumeDir(input: ResolveResumeDirInput): string {
  const dir = input.flag ?? envString(input.env, 'RESUME_DIR') ?? input.config.resume.dir;
  return dir ? resolve(input.cwd, expandHome(dir, input.home)) : input.fallback;
}

function checkSources(values: readonly unknown[]): void {
  const unknown = values.find((value) => typeof value !== 'string' || !isJobSource(value));
  if (unknown !== undefined) {
    throw new CliError(
      'CONFIG',
      `Unknown source ${JSON.stringify(unknown)}. Use one of: ${JOB_SOURCES.join(', ')}`,
    );
  }
}

export interface ResolveSearchInput {
  config: LoadedConfig;
  env: NodeJS.ProcessEnv;
  flags: SearchLayer;
  profile?: string;
  home?: string;
}

/**
 * defaults < config top level < named profile < env < flags. The profile beats
 * general config because naming it is more specific than setting a global.
 */
export function resolveSearch(input: ResolveSearchInput): SearchSettings {
  let profileLayer: SearchLayer = {};
  if (input.profile) {
    const found = input.config.profiles[input.profile];
    if (!found) {
      const known = Object.keys(input.config.profiles);
      throw new CliError(
        'CONFIG',
        `Unknown profile "${input.profile}". ${
          known.length ? `Available profiles: ${known.join(', ')}` : 'No profiles are defined.'
        }`,
      );
    }
    profileLayer = found;
  }

  const merged: SearchSettings = {
    ...DEFAULT_SEARCH,
    ...compact(input.config.base),
    ...compact(profileLayer),
    ...envSearchLayer(input.env),
    ...compact(input.flags),
  };

  if (merged.outDir && merged.outDir !== '-') {
    merged.outDir = expandHome(merged.outDir, input.home);
  }
  requireCount(merged.limit, '--limit');
  if (!Number.isFinite(merged.timeout) || merged.timeout <= 0) {
    throw new CliError('USAGE', `--timeout must be a positive number, got "${merged.timeout}".`);
  }
  merged.sources = [...new Set(merged.sources)];
  if (!merged.sources.length) throw new CliError('USAGE', 'At least one source is required.');

  checkRoles('Y Combinator', merged.ycombinatorRoles, merged.sources.includes('ycombinator'));
  checkRoles('Wellfound', merged.wellfoundRoles, merged.sources.includes('wellfound'));
  return merged;
}

/** A role becomes a URL path segment, so only a slug is let through. */
function checkRoles(board: string, roles: readonly string[], selected: boolean): void {
  if (selected && !roles.length) {
    throw new CliError('USAGE', `${board} needs at least one role, for example software-engineer.`);
  }
  const badRole = roles.find((role) => !/^[a-z0-9-]+$/.test(role));
  if (badRole !== undefined) {
    throw new CliError(
      'CONFIG',
      `Unknown ${board} role "${badRole}". Use a role page slug such as software-engineer.`,
    );
  }
}

export function resolveServe(
  config: LoadedConfig,
  env: NodeJS.ProcessEnv,
  flags: Partial<ServeSettings>,
): ServeSettings {
  const settings = {
    ...DEFAULT_SERVE,
    ...compact(config.serve),
    ...envServeLayer(env),
    ...compact(flags),
  };
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    throw new CliError(
      'USAGE',
      `--port must be a whole number from 1 to 65535, got "${settings.port}".`,
    );
  }
  return settings;
}

const SERVE_FIELDS = { port: 'number', host: 'string' } as const satisfies Record<
  string,
  FieldType
>;

const RESUME_FIELDS = { dir: 'string' } as const satisfies Record<string, FieldType>;

function fieldTypeFor(keyPath: string[]): FieldType {
  const [head, ...rest] = keyPath;
  if (head === 'serve' && rest.length === 1 && rest[0]! in SERVE_FIELDS) {
    return SERVE_FIELDS[rest[0] as keyof typeof SERVE_FIELDS];
  }
  if (head === 'resume' && rest.length === 1 && rest[0]! in RESUME_FIELDS) {
    return RESUME_FIELDS[rest[0] as keyof typeof RESUME_FIELDS];
  }
  const leaf =
    head === 'profiles' && rest.length === 2 ? rest[1]! : keyPath.length === 1 ? head! : '';
  if (leaf in SEARCH_FIELDS) return SEARCH_FIELDS[leaf as SearchFieldKey];
  throw new CliError('CONFIG', `Unknown config key "${keyPath.join('.')}".`);
}

export function coerceConfigValue(keyPath: string[], raw: string): ConfigValue {
  return parseField(fieldTypeFor(keyPath), raw, `"${keyPath.join('.')}"`, 'CONFIG');
}

/** Writes one dotted key into the user config file, preserving the other keys. */
export async function writeUserConfigValue(
  file: string,
  keyPath: string[],
  value: ConfigValue,
): Promise<void> {
  const existing = existsSync(file) ? parseToml(await readFile(file, 'utf-8')) : {};
  const root = existing as Record<string, unknown>;

  let cursor = root;
  for (const segment of keyPath.slice(0, -1)) {
    const next = cursor[segment];
    if (next === undefined) {
      cursor[segment] = {};
    } else if (!isRecord(next)) {
      throw new CliError(
        'CONFIG',
        `Cannot set "${keyPath.join('.')}": "${segment}" is not a table.`,
      );
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[keyPath.at(-1)!] = value;

  const text = stringifyToml(root);
  parseConfigLayer(text, file);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${text}\n`, 'utf-8');
}
