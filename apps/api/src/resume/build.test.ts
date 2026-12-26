import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { compile, firstOverflowIndex, parsePageCount } from './build.ts';

const tectonic = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: tectonic.spawn,
}));

function fakeTectonic(_command: string, args: string[]) {
  const input = args.at(-1)!.replace(/\.tex$/, '');
  const output = join(args[args.indexOf('--outdir') + 1]!, basename(input));
  const broken = [`${input}.tex`, `${input}.aux`].some(
    (file) => existsSync(file) && readFileSync(file, 'utf-8').includes('BROKEN'),
  );
  writeFileSync(
    `${output}.log`,
    broken ? '! Undefined control sequence.' : 'Output written on resume.pdf (1 page, 9 bytes).',
  );
  if (args.includes('--keep-intermediates')) {
    writeFileSync(`${output}.aux`, broken ? 'BROKEN' : 'references');
    writeFileSync(`${output}.out`, 'bookmarks');
  }
  if (!broken) writeFileSync(`${output}.pdf`, 'pdf');
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  setImmediate(() => child.emit('close', broken ? 1 : 0));
  return child;
}

describe('compile', () => {
  const tempDir = () => mkdtemp(join(tmpdir(), 'is-dl-compile-'));

  beforeEach(() => {
    tectonic.spawn.mockImplementation(fakeTectonic);
  });

  test('carries only the .aux over to the next build', async () => {
    const dir = await tempDir();

    await compile('fine', dir, 'ai');

    expect((await readdir(dir)).sort()).toEqual(['ai.aux', 'ai.log', 'ai.pdf', 'ai.tex']);
  });

  test('builds past a broken .aux from an earlier build', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'ai.aux'), 'BROKEN');

    await expect(compile('fine', dir, 'ai')).resolves.toMatchObject({ pages: 1 });
  });

  test('reports a TeX error and drops the .aux', async () => {
    const dir = await tempDir();
    await compile('fine', dir, 'ai');

    await expect(compile('BROKEN', dir, 'ai')).rejects.toThrow('Undefined control sequence');
    expect(existsSync(join(dir, 'ai.aux'))).toBe(false);
  });
});

describe('page count gate', () => {
  test('reads a one page build', () => {
    expect(parsePageCount('Output written on resume-ai.pdf (1 page, 24512 bytes).')).toBe(1);
  });

  test('reads a silent second page', () => {
    expect(parsePageCount('Output written on /tmp/x/resume-ai.pdf (2 pages, 48000 bytes).')).toBe(
      2,
    );
  });

  test('a log without the line is not silently treated as one page', () => {
    expect(parsePageCount('! LaTeX Error: File not found.')).toBeNull();
  });
});

describe('overflow search', () => {
  test.each([
    [1, 1],
    [2, 1],
    [2, 2],
    [7, 1],
    [7, 4],
    [7, 7],
    [16, 1],
    [16, 9],
    [16, 16],
  ])('finds the first overflowing of %i sections (%i)', async (count, first) => {
    const probed: number[] = [];
    const found = await firstOverflowIndex(count, (index) => {
      probed.push(index);
      return Promise.resolve(index >= first);
    });

    expect(found).toBe(first);
    expect(probed).not.toContain(count);
    expect(probed.length).toBeLessThanOrEqual(Math.ceil(Math.log2(count)));
  });
});
