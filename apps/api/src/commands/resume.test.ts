import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import type { CliBase } from '../cli-context.ts';
import { CliError } from '../errors.ts';
import { ensureDir } from '../fs.ts';
import { resolvePaths } from '../paths.ts';
import { array, constantFrom, forAll } from '../property.ts';
import { resumeCommand } from './resume.ts';

const build = vi.hoisted(() => ({
  compile: vi.fn(),
  checkExtraction: vi.fn(),
  findOverflowSection: vi.fn(),
}));

vi.mock('../resume/build.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../resume/build.ts')>()),
  ...build,
}));

async function base(): Promise<CliBase> {
  const home = await mkdtemp(join(tmpdir(), 'is-dl-resume-cmd-'));
  const env = { XDG_DATA_HOME: join(home, 'data'), XDG_CONFIG_HOME: join(home, 'config') };
  return {
    paths: resolvePaths(env, home, 'linux'),
    cwd: home,
    env,
    signal: new AbortController().signal,
  };
}

function quietly(run: () => Promise<void>): Promise<void> {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  return run();
}

afterEach(() => {
  vi.restoreAllMocks();
});

const outcome = constantFrom('fits', 'two pages', 'unextractable', 'no pdftotext');

describe('resume build properties', () => {
  test('resume.pdf is always the last build that passed every gate', async () => {
    await forAll(
      array(outcome, { minLength: 1, maxLength: 5 }),
      async (outcomes) => {
        const ctx = await base();
        await quietly(() => resumeCommand(ctx, ['init']));
        const published = join(ctx.paths.resumeBuildDir, 'default', 'resume.pdf');
        let lastGood: string | null = null;

        for (const [attempt, result] of outcomes.entries()) {
          const stamp = `build ${attempt}`;
          build.compile.mockImplementation(async (_tex: string, outDir: string, name: string) => {
            await ensureDir(outDir);
            const pdf = join(outDir, `${name}.pdf`);
            await writeFile(pdf, stamp);
            return { pdf, log: '', pages: result === 'two pages' ? 2 : 1 };
          });
          build.findOverflowSection.mockResolvedValue(null);
          build.checkExtraction.mockResolvedValue(
            result === 'no pdftotext'
              ? null
              : {
                  ok: result !== 'unextractable',
                  missing: result === 'unextractable' ? ['x'] : [],
                },
          );

          const built = quietly(() => resumeCommand(ctx, ['build', '--variant', 'default']));
          if (result === 'fits') {
            await built;
            lastGood = stamp;
          } else {
            await expect(built).rejects.toBeInstanceOf(CliError);
          }
          vi.restoreAllMocks();

          expect(existsSync(published) ? await readFile(published, 'utf-8') : null).toBe(lastGood);
        }
      },
      { runs: 30 },
    );
  });
});

describe('resume build --all', () => {
  const variant = (name: string) =>
    `  ${name}:\n    headline: Engineer\n    sections: [education, experience, skills]\n`;

  test.each([
    ['ERROR', 'two pages', 'two pages'],
    ['DEPENDENCY', 'no pdftotext', 'no pdftotext'],
    ['ERROR', 'two pages', 'no pdftotext'],
  ] as const)(
    'reports every failed variant with code %s',
    async (code, alphaOutcome, gammaOutcome) => {
      const ctx = await base();
      await quietly(() => resumeCommand(ctx, ['init']));
      await writeFile(
        join(ctx.paths.resumeDir, 'variants.yaml'),
        `variants:\n${['alpha', 'beta', 'gamma'].map(variant).join('')}`,
      );
      const outcomes: Record<string, string> = {
        alpha: alphaOutcome,
        beta: 'fits',
        gamma: gammaOutcome,
      };
      build.compile.mockImplementation(async (_tex: string, outDir: string, name: string) => {
        await ensureDir(outDir);
        const pdf = join(outDir, `${name}.pdf`);
        await writeFile(pdf, name);
        return { pdf, log: '', pages: outcomes[name] === 'two pages' ? 2 : 1 };
      });
      build.findOverflowSection.mockResolvedValue('skills');
      build.checkExtraction.mockImplementation(async (pdf: string) =>
        outcomes[await readFile(pdf, 'utf-8')] === 'no pdftotext'
          ? null
          : { ok: true, missing: [] },
      );

      const error = await quietly(() => resumeCommand(ctx, ['build', '--all'])).catch(
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(CliError);
      expect(error).toMatchObject({
        code,
        message: expect.stringMatching(
          /^2 variants failed to build:\n {2}alpha: .+\n {2}gamma: .+$/,
        ),
      });
    },
  );
});
