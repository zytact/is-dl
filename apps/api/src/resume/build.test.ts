import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, test, vi } from 'vite-plus/test';
import { compile, firstOverflowIndex, parsePageCount } from './build.ts';

const tectonic = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: tectonic.spawn,
}));

function fakeTectonic(_command: string, args: string[]) {
  const base = args.at(-1)!.replace(/\.tex$/, '');
  const broken = [`${base}.tex`, `${base}.aux`, `${base}.out`].some(
    (file) => existsSync(file) && readFileSync(file, 'utf-8').includes('BROKEN'),
  );
  writeFileSync(
    `${base}.log`,
    broken ? '! Undefined control sequence.' : 'Output written on resume.pdf (1 page, 9 bytes).',
  );
  if (!broken) writeFileSync(`${base}.aux`, 'references');
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  setImmediate(() => child.emit('close', broken ? 1 : 0));
  return child;
}

describe('compile', () => {
  test.each(['aux', 'out'])('builds past a broken .%s from the last build', async (extension) => {
    tectonic.spawn.mockImplementation(fakeTectonic);
    const dir = await mkdtemp(join(tmpdir(), 'is-dl-compile-'));
    await writeFile(join(dir, `ai.${extension}`), 'BROKEN');

    await expect(compile('fine', dir, 'ai')).resolves.toMatchObject({ pages: 1 });
  });

  test('reports a TeX error that a clean build has too', async () => {
    tectonic.spawn.mockImplementation(fakeTectonic);
    const dir = await mkdtemp(join(tmpdir(), 'is-dl-compile-'));
    await compile('fine', dir, 'ai');

    await expect(compile('BROKEN', dir, 'ai')).rejects.toThrow('Undefined control sequence');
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
