import { mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { describe, expect, test } from 'vite-plus/test';
import { ensureDir } from './fs.ts';
import {
  attachFile,
  jobNotesDir,
  listAttachments,
  listNotes,
  type NewNote,
  type Note,
  noteId,
  parseNote,
  readNote,
  removeAttachment,
  removeNote,
  titleFromBody,
  updateNote,
  writeNote,
} from './notes.ts';
import { isRecord } from './parse.ts';
import type { AppPaths } from './paths.ts';
import { constantFrom, forAll, map, oneOf, record, type Sample, string } from './property.ts';

async function notesPaths(): Promise<AppPaths> {
  const data = await mkdtemp(join(tmpdir(), 'is-dl-notes-'));
  return { notesDir: join(data, 'notes') } as AppPaths;
}

function note(overrides: Partial<NewNote> = {}): NewNote {
  return {
    source: 'unstop',
    jobId: '4055',
    title: 'Comp and process',
    url: 'https://docs.google.com/document/d/abc',
    company: 'Acme',
    role: 'Backend Intern',
    createdAt: '2026-09-03T10:15:00.000Z',
    body: 'Stipend is 40k a month.\nThey interview in three rounds.',
    ...overrides,
  };
}

const UNSTOP_4055 = { source: 'unstop', jobId: '4055' } as const;

describe('storing the text', () => {
  test('round-trips the body and its metadata through the file', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());

    expect(written.noteId).toBe('20260903T101500Z-comp-and-process');
    const read = await readNote(paths, UNSTOP_4055, written.noteId);
    expect(read.body).toBe('Stipend is 40k a month.\nThey interview in three rounds.');
    expect(read.url).toBe('https://docs.google.com/document/d/abc');
    expect(read.company).toBe('Acme');
    expect(read.role).toBe('Backend Intern');
    expect(read.createdAt).toBe('2026-09-03T10:15:00.000Z');
  });

  test('keeps the text byte for byte, including indentation and blank lines', async () => {
    const paths = await notesPaths();
    const body = '\n  leading blank line\n\n    indented code block\n\ntrailing spaces   \n\n\n';
    const written = await writeNote(paths, note({ body }));

    expect((await readNote(paths, UNSTOP_4055, written.noteId)).body).toBe(body);
  });

  test('leaves the body readable as plain markdown', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note({ body: '# Heading\n\nSome **text**.' }));

    expect(await readFile(written.file, 'utf-8')).toContain('# Heading\n\nSome **text**.');
  });

  test('gives two notes written in the same second their own files', async () => {
    const paths = await notesPaths();
    const first = await writeNote(paths, note());
    const second = await writeNote(paths, note({ body: 'Different text.' }));

    expect(second.noteId).toBe(`${first.noteId}-2`);
    expect((await readNote(paths, UNSTOP_4055, second.noteId)).body).toBe('Different text.');
  });

  test('keeps the same id on two boards apart', async () => {
    const paths = await notesPaths();
    await writeNote(paths, note({ source: 'unstop', body: 'Unstop text.' }));
    await writeNote(paths, note({ source: 'linkedin', body: 'LinkedIn text.' }));

    const notes = await listNotes(paths, { jobId: '4055' });
    expect(notes.map((n) => [n.source, n.body])).toEqual([
      ['linkedin', 'LinkedIn text.'],
      ['unstop', 'Unstop text.'],
    ]);
  });

  test('refuses a job id that would escape the notes directory', async () => {
    const paths = await notesPaths();
    expect(() => jobNotesDir(paths, { source: 'unstop', jobId: '../../etc' })).toThrow(
      /not a name/,
    );
  });
});

describe('listing and reading', () => {
  test('orders newest first across jobs and boards', async () => {
    const paths = await notesPaths();
    await writeNote(paths, note({ jobId: '1', createdAt: '2026-08-01T00:00:00.000Z' }));
    await writeNote(paths, note({ jobId: '2', createdAt: '2026-09-01T00:00:00.000Z' }));
    await writeNote(paths, note({ jobId: '3', createdAt: '2026-07-01T00:00:00.000Z' }));

    expect((await listNotes(paths)).map((n) => n.jobId)).toEqual(['2', '1', '3']);
  });

  test('reads a file dropped in by hand, front matter or not', async () => {
    const paths = await notesPaths();
    const dir = jobNotesDir(paths, { source: 'linkedin', jobId: '999' });
    await ensureDir(dir);
    await writeFile(join(dir, 'recruiter-email.md'), 'They emailed about the offer.\n', 'utf-8');

    const [read] = await listNotes(paths, { jobId: '999' });
    expect(read?.title).toBe('They emailed about the offer.');
    expect(read?.body).toBe('They emailed about the offer.\n');
    expect(read?.createdAt).toBeNull();
  });

  test('lists a note whose front matter does not parse, beside the others', async () => {
    const paths = await notesPaths();
    await writeNote(paths, note({ jobId: '1', title: 'Good' }));
    const broken = await writeNote(paths, note({ jobId: '2' }));
    await writeFile(broken.file, '---\ntitle: [unclosed\n---\n# Offer call\n', 'utf-8');

    const notes = await listNotes(paths);
    expect(notes.map((n) => [n.jobId, n.title, n.body, n.createdAt])).toEqual([
      ['1', 'Good', note().body, '2026-09-03T10:15:00.000Z'],
      ['2', 'Offer call', '# Offer call\n', '2026-09-03T10:15:00.000Z'],
    ]);
  });

  test('names the note when it is not there', async () => {
    const paths = await notesPaths();
    await expect(readNote(paths, UNSTOP_4055, 'nope')).rejects.toThrow(/No note "nope"/);
  });

  test('removing one leaves the others', async () => {
    const paths = await notesPaths();
    const first = await writeNote(paths, note({ title: 'One' }));
    await writeNote(paths, note({ title: 'Two' }));

    await removeNote(paths, UNSTOP_4055, first.noteId);
    expect((await listNotes(paths, { jobId: '4055' })).map((n) => n.title)).toEqual(['Two']);
  });
});

describe('editing', () => {
  test('replaces the text and leaves the id, path and creation time alone', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());

    const { note: edited, changed } = await updateNote(paths, UNSTOP_4055, written.noteId, () => ({
      body: 'They raised it.',
    }));

    expect(changed).toBe(true);
    expect(edited.noteId).toBe(written.noteId);
    expect(edited.file).toBe(written.file);
    expect(edited.createdAt).toBe('2026-09-03T10:15:00.000Z');
    expect((await readNote(paths, UNSTOP_4055, written.noteId)).body).toBe('They raised it.');
  });

  test('a new title rewrites the front matter and never the file name', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());

    const { note: edited } = await updateNote(paths, UNSTOP_4055, written.noteId, () => ({
      title: 'After the call',
    }));

    expect(edited.noteId).toBe('20260903T101500Z-comp-and-process');
    expect((await readNote(paths, UNSTOP_4055, written.noteId)).title).toBe('After the call');
  });

  test('carries over what the edit does not name', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());

    await updateNote(paths, UNSTOP_4055, written.noteId, () => ({ title: 'After the call' }));

    const read = await readNote(paths, UNSTOP_4055, written.noteId);
    expect(read.body).toBe('Stipend is 40k a month.\nThey interview in three rounds.');
    expect(read.url).toBe('https://docs.google.com/document/d/abc');
    expect(read.company).toBe('Acme');
    expect(read.role).toBe('Backend Intern');
  });

  test('keeps the new text byte for byte', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());
    const body = '  indented\n\ntrailing   \n\n';

    await updateNote(paths, UNSTOP_4055, written.noteId, () => ({ body }));

    expect((await readNote(paths, UNSTOP_4055, written.noteId)).body).toBe(body);
  });

  test('gives a file dropped in by hand front matter without inventing a creation time', async () => {
    const paths = await notesPaths();
    const dir = jobNotesDir(paths, { source: 'linkedin', jobId: '999' });
    await ensureDir(dir);
    await writeFile(join(dir, 'recruiter-email.md'), 'They emailed.\n', 'utf-8');
    const ref = { source: 'linkedin', jobId: '999' } as const;

    const { note: edited } = await updateNote(paths, ref, 'recruiter-email', () => ({
      body: 'They emailed twice.\n',
    }));

    expect(edited.createdAt).toBeNull();
    expect((await readNote(paths, ref, 'recruiter-email')).title).toBe('They emailed.');
  });

  test('leaves the file alone when the edit says nothing new', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());
    await utimes(written.file, 0, 0);
    const before = await stat(written.file);

    const { changed } = await updateNote(paths, UNSTOP_4055, written.noteId, () => ({
      body: written.body,
      title: written.title,
    }));

    expect(changed).toBe(false);
    expect((await stat(written.file)).mtimeMs).toBe(before.mtimeMs);
  });

  test('names the note when it is not there', async () => {
    const paths = await notesPaths();
    await expect(updateNote(paths, UNSTOP_4055, 'nope', () => ({ body: 'x' }))).rejects.toThrow(
      /No note "nope"/,
    );
  });

  test('applies the edit to the note as it is once the edit is ready', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());

    const { note: edited } = await updateNote(paths, UNSTOP_4055, written.noteId, async () => {
      await updateNote(paths, UNSTOP_4055, written.noteId, () => ({
        url: 'https://example.com/new',
      }));
      return { body: 'New body.' };
    });

    expect([edited.url, edited.body]).toEqual(['https://example.com/new', 'New body.']);
    expect(await readNote(paths, UNSTOP_4055, written.noteId)).toEqual(edited);
  });

  test('refuses a note whose front matter does not parse, before asking for the edit', async () => {
    const paths = await notesPaths();
    const written = await writeNote(paths, note());
    const text = '---\ntitle: [unclosed\ncompany: Acme\n---\nBody.\n';
    await writeFile(written.file, text, 'utf-8');
    let asked = false;

    const edit = updateNote(paths, UNSTOP_4055, written.noteId, () => {
      asked = true;
      return { body: 'New body.' };
    });

    await expect(edit).rejects.toThrow(`The front matter in ${written.file} is not valid YAML`);
    expect(asked).toBe(false);
    expect(await readFile(written.file, 'utf-8')).toBe(text);
  });
});

describe('attachments', () => {
  test('copies the bytes unchanged and keeps the extension', async () => {
    const paths = await notesPaths();
    const source = join(await mkdtemp(join(tmpdir(), 'is-dl-src-')), 'brief.pdf');
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x00, 0xff]);
    await writeFile(source, bytes);

    const attached = await attachFile(paths, UNSTOP_4055, source);
    expect(attached.name).toBe('brief.pdf');
    expect(await readFile(attached.file)).toEqual(bytes);
    expect(attached.bytes).toBe(bytes.length);
  });

  test('never lets a file name become a path, and never collides', async () => {
    const paths = await notesPaths();
    const dir = await mkdtemp(join(tmpdir(), 'is-dl-src-'));
    const source = join(dir, 'take home.docx');
    await writeFile(source, 'x');

    const revised = join(dir, 'revised.docx');
    await writeFile(revised, 'y');

    const first = await attachFile(paths, UNSTOP_4055, source);
    const second = await attachFile(paths, UNSTOP_4055, source, '../../escape.docx');
    const third = await attachFile(paths, UNSTOP_4055, revised, 'take home.docx');
    expect(first.name).toBe('take-home.docx');
    expect(second.name).toBe('escape.docx');
    expect(third.name).toBe('take-home-2.docx');
    expect(await readFile(first.file, 'utf-8')).toBe('x');
    expect(await readFile(third.file, 'utf-8')).toBe('y');
    expect((await listAttachments(paths, UNSTOP_4055)).map((f) => f.name)).toEqual([
      'escape.docx',
      'take-home-2.docx',
      'take-home.docx',
    ]);

    await removeAttachment(paths, UNSTOP_4055, 'escape.docx');
    expect((await listAttachments(paths, UNSTOP_4055)).map((f) => f.name)).toEqual([
      'take-home-2.docx',
      'take-home.docx',
    ]);
  });

  test('stays out of the note listing', async () => {
    const paths = await notesPaths();
    const source = join(await mkdtemp(join(tmpdir(), 'is-dl-src-')), 'brief.pdf');
    await writeFile(source, 'x');
    await attachFile(paths, UNSTOP_4055, source);

    expect(await listNotes(paths, { jobId: '4055' })).toEqual([]);
  });
});

describe('titles', () => {
  test('falls back to the first line of the text', () => {
    expect(titleFromBody('\n\n## Hiring process\n\nRounds.')).toBe('Hiring process');
  });

  test('survives a title with nothing sluggable in it', () => {
    expect(noteId('!!!', '2026-09-03T10:15:00.000Z')).toBe('20260903T101500Z-note');
  });
});

describe('parsing', () => {
  test('ignores front matter that is not a mapping', () => {
    const parsed = parseNote(UNSTOP_4055, 'x', '/tmp/x.md', '---\n- a\n- b\n---\nBody.');
    expect(parsed.title).toBe('Body.');
    expect(parsed.body).toBe('Body.');
  });

  test('treats a body that opens with a rule as body', () => {
    const parsed = parseNote(UNSTOP_4055, 'x', '/tmp/x.md', '---\ntitle: T\n---\n---\nBody.');
    expect(parsed.title).toBe('T');
    expect(parsed.body).toBe('---\nBody.');
  });

  test.each([
    'Backend Intern',
    'null',
    '2026-09-03T10:15:00.000Z',
    '2026-09-03',
    'Role: Backend',
    'Role:',
    'C# developer',
    'Acme #1',
    '"quoted"',
    "it's",
    'true',
    'False',
    'yes',
    'No',
    'on',
    '42',
    '3rd shift',
    '0x1F',
    'Zürich office',
    '東京',
    '~',
    '- item',
    '[a, b]',
    '{a: b}',
    '*anchor',
    '&ref',
    '|',
    '>',
    '@handle',
    '`code`',
    '%percent',
  ])('reads front matter value %j the way YAML does', (value) => {
    const yaml = `title: T\ncompany: ${value}\n`;
    const fast = parseNote(UNSTOP_4055, 'x', '/tmp/x.md', `---\n${yaml}---\nBody.`).company;
    const full = () => {
      try {
        const front: unknown = parseYaml(yaml);
        const company = isRecord(front) ? front.company : undefined;
        return typeof company === 'string' && company.trim() ? company : null;
      } catch {
        return null;
      }
    };
    expect(fast).toBe(full());
  });
});

const noteText = string(
  constantFrom('a', 'Z', ' ', '\n', '---', ': ', '#', '"', "'", '- ', '{}', 'true', '1', '|'),
  { minLength: 1, maxLength: 6 },
);

const fieldEdit = oneOf(
  constantFrom({ kind: 'untouched' as const }, { kind: 'same' as const }),
  map(noteText, (value) => ({ kind: 'new' as const, value })),
);

type FieldEdit = Sample<typeof fieldEdit>;

function editedValue(edit: FieldEdit, current: string | null): string | undefined {
  if (edit.kind === 'new') return edit.value;
  return edit.kind === 'same' ? (current ?? undefined) : undefined;
}

function says(note: Note) {
  return { title: note.title, url: note.url, body: note.body };
}

describe('note edit properties', () => {
  test('an edit reports a change exactly when the note reads differently, and keeps what it set', async () => {
    const plan = record({
      title: noteText,
      url: noteText,
      body: noteText,
      titleEdit: fieldEdit,
      urlEdit: fieldEdit,
      bodyEdit: fieldEdit,
    });
    await forAll(
      plan,
      async (plan) => {
        const paths = await notesPaths();
        const written = await writeNote(
          paths,
          note({ title: plan.title, url: plan.url, body: plan.body }),
        );
        const current = await readNote(paths, written, written.noteId);
        if (plan.title.trim()) expect(current.title).toBe(plan.title);
        if (plan.url.trim()) expect(current.url).toBe(plan.url);
        expect(current.body).toBe(plan.body);

        const edit = {
          title: editedValue(plan.titleEdit, current.title),
          url: editedValue(plan.urlEdit, current.url),
          body: editedValue(plan.bodyEdit, current.body),
        };
        const before = await readFile(written.file, 'utf-8');

        const { note: updated, changed } = await updateNote(
          paths,
          written,
          written.noteId,
          () => edit,
        );

        const after = await readNote(paths, written, written.noteId);
        expect(says(after)).toEqual(says(updated));
        expect(changed).toBe(!isDeepStrictEqual(says(after), says(current)));
        if (!changed) expect(await readFile(written.file, 'utf-8')).toBe(before);
        if (edit.title?.trim()) expect(after.title).toBe(edit.title);
        if (edit.url?.trim()) expect(after.url).toBe(edit.url);
        if (edit.body !== undefined) expect(after.body).toBe(edit.body);
      },
      { runs: 60 },
    );
  });
});
