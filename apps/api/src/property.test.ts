import { describe, expect, test } from 'vite-plus/test';
import { array, forAll, integer, mulberry32, record } from './property.ts';

describe('the property runner', () => {
  test('replays the same values for the same seed', () => {
    const draw = (seed: number) => {
      const random = mulberry32(seed);
      return Array.from({ length: 5 }, () => array(integer(0, 9))(random).value);
    };
    expect(draw(7)).toEqual(draw(7));
    expect(draw(7)).not.toEqual(draw(8));
  });

  test('shrinks a failure to the smallest counterexample', async () => {
    const failing = forAll(array(integer(0, 100)), (values) => {
      expect(values.reduce((sum, value) => sum + value, 0)).toBeLessThan(50);
    });
    await expect(failing).rejects.toThrow(/Shrunk in \d+ steps to:\n\[ 50 \]/);
  });

  test('reports the same counterexample however many runs go at once', async () => {
    const failure = (concurrency: number) => {
      let started = 0;
      return forAll(
        integer(0, 100),
        async (value) => {
          const laterRunsFinishFirst = 40 - 5 * (started++ % 8);
          await new Promise((resolve) => setTimeout(resolve, laterRunsFinishFirst));
          expect(value).toBeLessThan(50);
        },
        { concurrency },
      ).catch(String);
    };
    const alone = await failure(1);
    expect(alone).toMatch(/Property failed on run \d+ of 100/);
    expect(await failure(8)).toBe(alone);
  });

  test('shrinks each field of a record on its own', async () => {
    const failing = forAll(record({ low: integer(0, 50), high: integer(0, 50) }), (pair) => {
      expect(pair.low < 10 || pair.high < 20).toBe(true);
    });
    await expect(failing).rejects.toThrow(/\{ low: 10, high: 20 \}/);
  });
});
