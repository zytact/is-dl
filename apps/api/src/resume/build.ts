import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CliError } from '../errors.ts';
import { ensureDir } from '../fs.ts';
import { plainInline } from './inline.ts';
import { renderBody } from './latex.ts';
import {
  parseResume,
  parseVariants,
  type ResolvedVariant,
  type Resume,
  resolveVariant,
  type Variants,
} from './schema.ts';

export interface ResumeProject {
  dir: string;
  resume: Resume;
  variants: Variants;
  preamble: string;
}

export const RESUME_FILES = {
  resume: 'resume.yaml',
  variants: 'variants.yaml',
  preamble: 'preamble.tex',
} as const;

export async function loadProject(dir: string): Promise<ResumeProject> {
  const missing = Object.values(RESUME_FILES).filter((name) => !existsSync(join(dir, name)));
  if (missing.length) {
    throw new CliError('CONFIG', `Missing ${missing.join(', ')} in ${dir}. Run: is-dl resume init`);
  }
  const read = (name: string) => readFile(join(dir, name), 'utf-8');
  const [resume, variants, preamble] = await Promise.all([
    read(RESUME_FILES.resume),
    read(RESUME_FILES.variants),
    read(RESUME_FILES.preamble),
  ]);
  return {
    dir,
    resume: parseResume(resume, RESUME_FILES.resume),
    variants: parseVariants(variants, RESUME_FILES.variants),
    preamble,
  };
}

export function selectVariant(project: ResumeProject, name: string): ResolvedVariant {
  const variant = project.variants[name];
  if (!variant) {
    const known = Object.keys(project.variants);
    throw new CliError(
      'CONFIG',
      `Unknown variant "${name}". ${known.length ? `Available: ${known.join(', ')}` : 'None defined.'}`,
    );
  }
  return resolveVariant(project.resume, variant);
}

function document(preamble: string, body: string): string {
  return `${preamble.trimEnd()}\n\n${body}\n\n\\end{document}\n`;
}

export function renderVariant(project: ResumeProject, variant: ResolvedVariant): string {
  return document(project.preamble, renderBody({ basics: project.resume.basics, variant }));
}

const PAGE_COUNT = /Output written on .*\((\d+) pages?/;

export function parsePageCount(log: string): number | null {
  const match = PAGE_COUNT.exec(log);
  return match ? Number(match[1]) : null;
}

export interface TectonicResult {
  pdf: string;
  log: string;
  pages: number;
}

async function run(
  command: string,
  args: string[],
  cwd: string,
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdout.resume();
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }));
  });
}

function tectonicMissing(): CliError {
  return new CliError(
    'DEPENDENCY',
    'tectonic not found. Install it from https://tectonic-typesetting.github.io/install.html ' +
      '(cargo install tectonic, brew install tectonic, or the prebuilt binary). Never with sudo.',
  );
}

async function runTectonic(texPath: string, outDir: string) {
  try {
    return await run(
      'tectonic',
      ['--keep-logs', '--keep-intermediates', '--outdir', outDir, '--chatter', 'minimal', texPath],
      dirname(texPath),
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw tectonicMissing();
    throw err;
  }
}

/** Compiles one .tex file and returns the parsed page count from the LaTeX log. */
export async function compile(tex: string, outDir: string, name: string): Promise<TectonicResult> {
  await ensureDir(outDir);
  const texPath = join(outDir, `${name}.tex`);
  await writeFile(texPath, tex, 'utf-8');

  const auxPath = join(outDir, `${name}.aux`);
  const scratchDir = await mkdtemp(join(outDir, `${name}-`));
  let result: { code: number; stderr: string };
  try {
    result = await runTectonic(texPath, scratchDir);
    if (result.code !== 0 && existsSync(auxPath)) {
      await rm(auxPath, { force: true });
      result = await runTectonic(texPath, scratchDir);
    }
    for (const extension of result.code === 0 ? ['log', 'pdf', 'aux'] : ['log']) {
      const produced = join(scratchDir, `${name}.${extension}`);
      if (existsSync(produced)) await rename(produced, join(outDir, `${name}.${extension}`));
    }
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }

  const logPath = join(outDir, `${name}.log`);
  const log = existsSync(logPath) ? await readFile(logPath, 'latin1') : result.stderr;
  if (result.code !== 0) {
    throw new CliError('ERROR', `tectonic failed for "${name}".\n${tail(log || result.stderr)}`);
  }

  const pages = parsePageCount(log);
  if (pages === null) {
    throw new CliError('ERROR', `Could not read the page count from ${logPath}.`);
  }
  return { pdf: join(outDir, `${name}.pdf`), log, pages };
}

function tail(text: string, lines = 25): string {
  return text.split('\n').slice(-lines).join('\n');
}

export async function firstOverflowIndex(
  count: number,
  overflows: (index: number) => Promise<boolean>,
): Promise<number> {
  let low = 1;
  let high = count;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (await overflows(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

export async function findOverflowSection(
  project: ResumeProject,
  variant: ResolvedVariant,
  outDir: string,
): Promise<string | null> {
  const index = await firstOverflowIndex(variant.sections.length, async (count) => {
    const partial: ResolvedVariant = { ...variant, sections: variant.sections.slice(0, count) };
    const { pages } = await compile(renderVariant(project, partial), outDir, `overflow-${count}`);
    return pages > 1;
  });
  return variant.sections[index - 1]?.title ?? null;
}

export interface ExtractionCheck {
  ok: boolean;
  missing: string[];
}

function normalize(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase();
}

/** The first words of a bullet are enough to prove the text stream is intact. */
function probes(variant: ResolvedVariant): string[] {
  const items = variant.sections.flatMap((section) => section.items);
  return items.flatMap((item) =>
    item.kind === 'entry'
      ? [item.role, ...item.bullets.map((bullet) => plainInline(bullet.text).slice(0, 40))]
      : [plainInline(item.text).slice(0, 40)],
  );
}

export async function checkExtraction(
  pdf: string,
  variant: ResolvedVariant,
  name: string,
): Promise<ExtractionCheck | null> {
  let text: string;
  try {
    const child = spawn('pdftotext', ['-layout', pdf, '-'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    text = await new Promise<string>((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
      });
      child.on('error', reject);
      child.on('close', (code) =>
        code === 0 ? resolve(out) : reject(new Error(`pdftotext exited ${code}`)),
      );
    });
  } catch {
    return null;
  }

  const haystack = normalize(text);
  const missing = [name, ...probes(variant)]
    .map(normalize)
    .filter((probe) => probe.length > 3 && !haystack.includes(probe));
  return { ok: missing.length === 0, missing };
}
