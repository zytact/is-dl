import { existsSync } from 'node:fs';
import { readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vite-plus/test';
import type { CliBase } from '../cli-context.ts';
import { type Note, readJobNotes, writeNote } from '../notes.ts';
import { notesCommand } from './notes.ts';
import { tempCliBase } from './temp-cli-base.ts';

const REF = { source: 'unstop', jobId: '4055' } as const;

/** A CLI base rooted in a fresh temp data directory holding one note. */
async function base(): Promise<CliBase> {
  const ctx = await tempCliBase('notes-cmd');
  await writeNote(ctx.paths, {
    ...REF,
    title: 'Comp and process',
    url: 'https://ex.com/doc',
    company: 'Acme',
    role: 'Backend Intern',
    createdAt: '2026-09-03T10:15:00.000Z',
    body: 'Stipend is 40k a month.\n',
  });
  return ctx;
}

async function edit(argv: string[]): Promise<Note> {
  const ctx = await base();
  await notesCommand(ctx, ['edit', '4055', '--quiet', ...argv]);
  const [note] = await readJobNotes(ctx.paths, REF);
  return note!;
}

describe('notes edit', () => {
  test('replaces the body from --text and keeps the front matter', async () => {
    const note = await edit(['--text', 'They raised it.\n']);

    expect(note.body).toBe('They raised it.\n');
    expect(note.title).toBe('Comp and process');
    expect(note.url).toBe('https://ex.com/doc');
    expect(note.company).toBe('Acme');
  });

  test('a title-only edit leaves the body alone instead of asking for one', async () => {
    const note = await edit(['--title', 'Comp, after the call']);

    expect(note.title).toBe('Comp, after the call');
    expect(note.body).toBe('Stipend is 40k a month.\n');
    expect(note.noteId).toBe('20260903T101500Z-comp-and-process');
  });

  test('a url-only edit leaves the body alone', async () => {
    const note = await edit(['--url', 'https://ex.com/other']);

    expect(note.url).toBe('https://ex.com/other');
    expect(note.body).toBe('Stipend is 40k a month.\n');
  });

  test('leaves the file alone when the text comes back unchanged', async () => {
    const ctx = await base();
    const [before] = await readJobNotes(ctx.paths, REF);
    await utimes(before!.file, 0, 0);
    const stamp = (await stat(before!.file)).mtimeMs;

    await notesCommand(ctx, ['edit', '4055', '--quiet', '--text', before!.body]);

    expect((await stat(before!.file)).mtimeMs).toBe(stamp);
  });

  test('refuses a job whose id names more than one note', async () => {
    const ctx = await base();
    await writeNote(ctx.paths, {
      ...REF,
      title: 'Recruiter email',
      url: null,
      company: null,
      role: null,
      createdAt: '2026-09-04T10:15:00.000Z',
      body: 'They emailed.\n',
    });

    await expect(notesCommand(ctx, ['edit', '4055', '--quiet', '--text', 'x'])).rejects.toThrow(
      /has 2 notes/,
    );
  });
});

describe('notes edit in $EDITOR', () => {
  const stdinIsTTY = process.stdin.isTTY;
  beforeEach(() => {
    process.stdin.isTTY = true;
  });
  afterEach(() => {
    process.stdin.isTTY = stdinIsTTY;
  });

  async function useEditor(ctx: CliBase, draft: string, after: string): Promise<CliBase> {
    const script = join(ctx.cwd, 'editor.mjs');
    await writeFile(
      script,
      [
        "import { rmSync, writeFileSync } from 'node:fs';",
        `writeFileSync(process.argv[2], ${JSON.stringify(draft)});`,
        after,
      ].join('\n'),
    );
    return { ...ctx, env: { ...ctx.env, VISUAL: '', EDITOR: `node "${script}"` } };
  }

  test('saves the draft and then deletes it', async () => {
    const plain = await base();
    const dirLog = join(plain.cwd, 'draft-dir');
    const ctx = await useEditor(
      plain,
      'Edited in the editor.\n',
      `writeFileSync(${JSON.stringify(dirLog)}, process.cwd());`,
    );

    await notesCommand(ctx, ['edit', '4055', '--quiet']);

    const [note] = await readJobNotes(ctx.paths, REF);
    expect(note!.body).toBe('Edited in the editor.\n');
    expect(existsSync(await readFile(dirLog, 'utf-8'))).toBe(false);
  });

  test('keeps the draft and names it when the save fails', async () => {
    const plain = await base();
    const [note] = await readJobNotes(plain.paths, REF);
    const ctx = await useEditor(
      plain,
      'My long draft.\n',
      `rmSync(${JSON.stringify(note!.file)});`,
    );

    const message = await notesCommand(ctx, ['edit', '4055', '--quiet']).then(
      () => 'no error',
      (error: Error) => error.message,
    );

    expect(message).toMatch(/^No note "[^"]+" for unstop:4055\. Draft kept at .+\.$/);
    const draft = message.replace(/^.* Draft kept at (.+)\.$/, '$1');
    expect(await readFile(draft, 'utf-8')).toBe('My long draft.\n');
    await rm(dirname(draft), { recursive: true });
  });

  test('refuses a note whose front matter does not parse before opening the editor', async () => {
    const plain = await base();
    const [note] = await readJobNotes(plain.paths, REF);
    const broken = '---\ntitle: [unclosed\n---\nBody.\n';
    await writeFile(note!.file, broken, 'utf-8');
    const opened = join(plain.cwd, 'editor-opened');
    const ctx = await useEditor(plain, 'Draft.\n', `writeFileSync(${JSON.stringify(opened)}, '');`);

    await expect(notesCommand(ctx, ['edit', '4055', '--quiet'])).rejects.toThrow(
      `The front matter in ${note!.file} is not valid YAML`,
    );
    expect(existsSync(opened)).toBe(false);
    expect(await readFile(note!.file, 'utf-8')).toBe(broken);
  });
});
