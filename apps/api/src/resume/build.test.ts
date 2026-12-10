import { describe, expect, test } from 'vite-plus/test';
import { firstOverflowIndex, parsePageCount } from './build.ts';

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
    [1, null],
    [7, 1],
    [7, 4],
    [7, 7],
    [7, null],
    [16, 1],
    [16, 9],
    [16, 16],
    [16, null],
  ])('finds the first overflowing of %i sections (%s)', async (count, first) => {
    const probed: number[] = [];
    const found = await firstOverflowIndex(count, (index) => {
      probed.push(index);
      return Promise.resolve(first !== null && index >= first);
    });

    expect(found).toBe(first);
    expect(probed.length).toBeLessThanOrEqual(Math.ceil(Math.log2(count + 1)));
  });
});
