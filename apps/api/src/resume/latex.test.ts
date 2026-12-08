import { describe, expect, test } from 'vite-plus/test';
import { CliError } from '../errors.ts';
import {
  array,
  boolean,
  constantFrom,
  forAll,
  integer,
  map,
  oneOf,
  record,
  string,
} from '../property.ts';
import { parseInline } from './inline.ts';
import { escapeLatex, escapeUrl, renderInline, renderSection } from './latex.ts';
import { type Item, parseResume, parseVariants, resolveVariant } from './schema.ts';

describe('latex escaping', () => {
  const cases: Array<[string, string]> = [
    ['U-Net++ segmentation masks', 'U-Net++ segmentation masks'],
    ['C++ and C#', 'C++ and C\\#'],
    ['reducing user confusion by 30%', 'reducing user confusion by 30\\%'],
    ['(PR #2563)', '(PR \\#2563)'],
    ['R&D and Q&A', 'R\\&D and Q\\&A'],
    ['snake_case_name', 'snake\\_case\\_name'],
    ['${HOME}', '\\$\\{HOME\\}'],
    ['~/.config', '\\textasciitilde{}/.config'],
    ['2^10 growth', '2\\textasciicircum{}10 growth'],
    ['a < b > c', 'a \\textless{} b \\textgreater{} c'],
    ['Full Stack | Internship', 'Full Stack \\textbar{} Internship'],
    ['C:\\Users', 'C:\\textbackslash{}Users'],
    ['₹25,000 per month', '\\faRupeeSign{}25,000 per month'],
  ];

  for (const [input, expected] of cases) {
    test(`escapes ${input}`, () => {
      expect(escapeLatex(input)).toBe(expected);
    });
  }

  test('a url cannot close the href argument it sits in', () => {
    expect(escapeUrl('https://example.com/a}b{c')).toBe('https://example.com/a\\%7Db\\%7Bc');
  });

  test('urls only escape what breaks href', () => {
    expect(escapeUrl('https://example.com/a_b?x=1&y=2#frag')).toBe(
      'https://example.com/a_b?x=1&y=2\\#frag',
    );
  });
});

const RESUME = `
basics:
  name: "Ada L"
  headline: "Engineer"
  contacts:
    - icon: "faGithub"
      text: "github.com/ada"
      url: "https://github.com/ada"
sections:
  - id: "work"
    title: "Experience"
    items:
      - id: "a"
        role: "Engineer"
        org: "Corp & Co"
        right: "2026"
        tags: ["rust"]
        bullets:
          - id: "a1"
            text: "Shipped 100% of it."
            tags: ["rust"]
          - id: "a2"
            text: "Wrote C++ glue."
            tags: ["c++"]
      - id: "b"
        role: "Intern"
        tags: []
        bullets: []
  - id: "skills"
    title: "Skills"
    items:
      - id: "s"
        label: "Languages"
        text: "Rust, C++"
        tags: ["rust"]
`;

describe('body rendering', () => {
  const resume = parseResume(RESUME, 'test');

  test('only uses environments the frozen preamble defines', () => {
    const tex = resume.sections.map(renderSection).join('\n');
    const environments = [...tex.matchAll(/\\begin\{(\w+)\}/g)].map((match) => match[1]);
    expect(new Set(environments)).toEqual(new Set(['twocolentry', 'onecolentry', 'highlights']));
  });

  test('bullet text is escaped', () => {
    expect(renderSection(resume.sections[0]!)).toContain('\\item Shipped 100\\% of it.');
  });

  test('an entry with no bullets emits no highlights block', () => {
    const section = renderSection({
      ...resume.sections[0]!,
      items: [resume.sections[0]!.items[1]!],
    });
    expect(section).not.toContain('highlights');
  });
});

const VARIANTS = `
variants:
  lean:
    headline: "Rust Engineer"
    sections: [work]
    lead: [b]
    drop: [a2]
`;

describe('variant resolution', () => {
  const resume = parseResume(RESUME, 'test');
  const variants = parseVariants(VARIANTS, 'test');

  test('lead reorders, drop removes, sections filter', () => {
    const resolved = resolveVariant(resume, variants.lean!);
    expect(resolved.sections.map((section) => section.id)).toEqual(['work']);
    expect(resolved.sections[0]!.items.map((item) => item.id)).toEqual(['b', 'a']);
    const first = resolved.sections[0]!.items[1]!;
    expect(first.kind === 'entry' && first.bullets.map((bullet) => bullet.id)).toEqual(['a1']);
  });

  test('a tag filter drops text items whose own tags do not match', () => {
    const withSkills = resolveVariant(resume, {
      ...variants.lean!,
      sections: ['work', 'skills'],
      drop: [],
      tags: ['c++'],
    });
    const skills = withSkills.sections.find((section) => section.id === 'skills');
    expect(skills?.items.map((item) => item.id) ?? []).toEqual([]);
  });

  test('a tag filter keeps text items whose own tags match', () => {
    const withSkills = resolveVariant(resume, {
      ...variants.lean!,
      sections: ['work', 'skills'],
      drop: [],
      tags: ['rust'],
    });
    const skills = withSkills.sections.find((section) => section.id === 'skills');
    expect(skills?.items.map((item) => item.id) ?? []).toEqual(['s']);
  });

  test('a tag filter keeps only bullets carrying one of those tags', () => {
    const resolved = resolveVariant(resume, { ...variants.lean!, drop: [], tags: ['c++'] });
    const entry = resolved.sections[0]!.items.find((item) => item.id === 'a')!;
    expect(entry.kind === 'entry' && entry.bullets.map((bullet) => bullet.id)).toEqual(['a2']);
  });

  test('an unknown id in a variant is a config error', () => {
    expect(() => resolveVariant(resume, { ...variants.lean!, drop: ['nope'] })).toThrow(CliError);
  });

  test('a variant name that cannot be a folder is a config error', () => {
    for (const name of ['..', 'ai/ml', 'a b']) {
      expect(() => parseVariants(VARIANTS.replace('lean:', `"${name}":`), 'test')).toThrow(
        CliError,
      );
    }
  });

  test('variant names differing only by case are a config error', () => {
    const twice = `${VARIANTS}  Lean:\n    headline: "Rust Engineer"\n`;
    expect(() => parseVariants(twice, 'test')).toThrow(CliError);
  });

  test('duplicate ids are rejected at parse time', () => {
    expect(() => parseResume(RESUME.replace('id: "b"', 'id: "a"'), 'test')).toThrow(CliError);
  });
});

const prose = string(
  constantFrom(
    'a',
    'Z',
    '7',
    ' ',
    '\n',
    '🙂',
    '\\',
    '{',
    '}',
    '%',
    '#',
    '&',
    '$',
    '_',
    '~',
    '^',
    '<',
    '>',
    '|',
    '₹',
  ),
  { maxLength: 24 },
);

const words = string(
  constantFrom('ab', ' ', '{', '}', '%', '#', '&', '_', '~', '\\*', '\\[', '\\\\'),
  { maxLength: 6 },
);

const url = string(constantFrom('https://x.dev/', '{', '}', '%', '#', '\\', '&', '_', '?q=1'), {
  minLength: 1,
  maxLength: 6,
});

const markup = string(
  oneOf(
    words,
    map(words, (text) => `**${text}**`),
    map(record({ text: words, url }), ({ text, url }) => `[${text}](${url})`),
  ),
  { maxLength: 5 },
);

function tokens(latex: string, pattern: RegExp): string[] {
  const found = latex.match(pattern) ?? [];
  expect(found.join(''), 'tokens cover the whole output').toBe(latex);
  return found;
}

function unbalanced(latex: string): string | null {
  let depth = 0;
  for (const token of tokens(latex, /\\[A-Za-z]+|\\[^A-Za-z]|[^\\]/gu)) {
    if (token === '%' || token === '#') return `a bare ${token} in ${latex}`;
    if (token === '{') depth++;
    if (token === '}' && --depth < 0) return `a } closes a group it did not open in ${latex}`;
  }
  return depth === 0 ? null : `${depth} group(s) left open in ${latex}`;
}

describe('latex escaping properties', () => {
  test('prose escapes to one safe token per character', async () => {
    await forAll(prose, (text) => {
      const escaped = tokens(escapeLatex(text), /\\[A-Za-z]+\{\}|\\[^A-Za-z]|[^\\]/gu);
      expect(escaped).toHaveLength(Array.from(text).length);
      expect(escaped.filter((token) => /^[\\{}%#&$_~^<>|₹]$/u.test(token))).toEqual([]);
    });
  });

  test('a url escapes to one token per character, with nothing that can end its href', async () => {
    await forAll(prose, (url) => {
      const escaped = tokens(escapeUrl(url), /\\%7[BD]|\\[\\#%]|[^\\]/gu);
      expect(escaped).toHaveLength(Array.from(url).length);
      expect(escaped.filter((token) => /^[\\{}%#]$/.test(token))).toEqual([]);
    });
  });

  test('rendered markup never closes a group it did not open or comments out the rest', async () => {
    await forAll(markup, (text) => {
      let nodes: ReturnType<typeof parseInline>;
      try {
        nodes = parseInline(text, 'test');
      } catch (error) {
        expect(error).toBeInstanceOf(CliError);
        return;
      }
      expect(unbalanced(renderInline(nodes))).toBeNull();
    });
  });
});

describe('variant name properties', () => {
  test('variant names parse exactly when no two share a build folder in any case', async () => {
    const name = map(
      record({ base: constantFrom('lean', 'full', 'ml'), mask: integer(0, 15) }),
      ({ base, mask }) =>
        Array.from(base, (char, i) => ((mask >> i) & 1 ? char.toUpperCase() : char)).join(''),
    );
    await forAll(array(name, { minLength: 1, maxLength: 4 }), (names) => {
      const yaml = `variants:\n${names.map((name) => `  "${name}":\n    headline: "x"\n`).join('')}`;
      const folders = new Set(names.map((name) => name.toLowerCase()));
      if (folders.size === names.length) {
        expect(Object.keys(parseVariants(yaml, 'test'))).toEqual(names);
      } else {
        expect(() => parseVariants(yaml, 'test')).toThrow(CliError);
      }
    });
  });
});

describe('variant tag properties', () => {
  test('a tag filter keeps exactly the text items and bullets that share a tag, plus untagged text', async () => {
    const tags = array(constantFrom<string[]>('ml', 'web', 'rust'), { maxLength: 2 });
    const plan = record({
      items: array(record({ text: boolean, tags, bullets: array(tags, { maxLength: 3 }) }), {
        maxLength: 5,
      }),
      wanted: tags,
    });
    const basics = parseResume(RESUME, 'test').basics;
    await forAll(plan, ({ items, wanted }) => {
      const shares = (own: string[]) => own.some((tag) => wanted.includes(tag));
      const resumeItems: Item[] = items.map((item, i) =>
        item.text
          ? { kind: 'text', id: `t${i}`, text: [], tags: item.tags }
          : {
              kind: 'entry',
              id: `e${i}`,
              role: 'Engineer',
              tags: item.tags,
              bullets: item.bullets.map((bulletTags, j) => ({
                id: `e${i}b${j}`,
                text: [],
                tags: bulletTags,
              })),
            },
      );
      const resolved = resolveVariant(
        { basics, sections: [{ id: 'work', title: 'Work', items: resumeItems }] },
        { name: 'v', headline: 'h', sections: [], lead: [], drop: [], tags: wanted },
      );
      const kept = new Map(
        resolved.sections.flatMap((section) => section.items).map((item) => [item.id, item]),
      );
      for (const item of resumeItems) {
        if (item.kind === 'text') {
          const keep = !wanted.length || !item.tags.length || shares(item.tags);
          expect(kept.has(item.id), item.id).toBe(keep);
          continue;
        }
        const bullets = item.bullets.filter((bullet) => !wanted.length || shares(bullet.tags));
        const shown = kept.get(item.id);
        expect(shown?.kind === 'entry' ? shown.bullets : undefined).toEqual(
          bullets.length || !item.tags.length ? bullets : undefined,
        );
      }
    });
  });
});
