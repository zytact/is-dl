import { describe, expect, test } from 'vite-plus/test';
import {
  array,
  boolean,
  constantFrom,
  forAll,
  integer,
  map,
  optional,
  record,
  string,
} from '../property.ts';
import type { LinkedInOptions, SearchQuery } from '../types.ts';
import { buildSearchUrl } from './search-url.ts';

const query: SearchQuery = {
  keywords: 'developer',
  location: '',
  limit: 1,
  remoteOnly: true,
  known: { has: () => false },
  blocked: { has: () => false },
};

function searchParams(
  options: Partial<LinkedInOptions>,
  overrides: Partial<SearchQuery> = {},
): URLSearchParams {
  const url = buildSearchUrl(
    { ...query, ...overrides },
    { browser: { kind: 'cdp', endpoint: '9222' }, debugDir: 'cache', timeout: 30_000, ...options },
  );
  return new URL(url).searchParams;
}

describe('buildSearchUrl', () => {
  test('writes known filters into the query text and drops unknown ones', () => {
    const params = searchParams(
      { experienceLevel: ['Internship', 'guru'], jobType: ['internship', 'FULL-TIME'] },
      { location: ' Berlin, Germany ' },
    );

    expect(params.get('keywords')).toBe(
      'developer, internship, full-time, remote, in Berlin, Germany',
    );
  });

  test('keeps the posting age as a URL filter', () => {
    const params = searchParams({ postedWithin: 'Past Week' }, { remoteOnly: false });

    expect(params.get('keywords')).toBe('developer');
    expect(params.get('f_TPR')).toBe('r604800');
  });
});

const EXPERIENCE_LEVELS = [
  'internship',
  'entry level',
  'associate',
  'mid-senior level',
  'director',
  'executive',
] as const;

const JOB_TYPES = [
  'full-time',
  'part-time',
  'contract',
  'temporary',
  'volunteer',
  'internship',
] as const;

const POSTED_WITHIN = {
  'past 24 hours': 'r86400',
  'past week': 'r604800',
  'past month': 'r2592000',
} as const;

function anyCase<const Label extends string>(labels: readonly Label[]) {
  return map(
    record({
      label: constantFrom(...labels),
      mask: integer(0, 0xffff),
      pad: constantFrom('', ' ', '\t '),
    }),
    ({ label, mask, pad }) => ({
      canonical: label,
      typed: `${pad}${Array.from(label, (char, i) =>
        (mask >> (i % 16)) & 1 ? char.toUpperCase() : char,
      ).join('')}${pad}`,
    }),
  );
}

describe('buildSearchUrl properties', () => {
  test('every casing of a known filter becomes its phrase, and nothing unknown gets in', async () => {
    const text = string(constantFrom('react', 'c++', 'r&d', '#1', '50%', ' ', 'node.js', '日本'), {
      maxLength: 4,
    });
    const search = record({
      keywords: text,
      location: text,
      remoteOnly: boolean,
      experienceLevel: array(anyCase(EXPERIENCE_LEVELS), { maxLength: 3 }),
      jobType: array(anyCase(JOB_TYPES), { maxLength: 3 }),
      unknown: array(constantFrom('guru', 'freelance', 'Senior'), { maxLength: 2 }),
      posted: optional(anyCase(Object.keys(POSTED_WITHIN) as (keyof typeof POSTED_WITHIN)[])),
    });
    await forAll(
      search,
      ({ keywords, location, remoteOnly, experienceLevel, jobType, unknown, posted }) => {
        const params = searchParams(
          {
            experienceLevel: [...experienceLevel.map(({ typed }) => typed), ...unknown],
            jobType: [...jobType.map(({ typed }) => typed), ...unknown],
            postedWithin: posted?.typed,
          },
          { keywords, location, remoteOnly },
        );
        const phrases = params.get('keywords')!.split(', ');
        for (const { canonical } of [...experienceLevel, ...jobType]) {
          expect(phrases).toContain(canonical);
        }
        for (const name of unknown) expect(phrases).not.toContain(name.toLowerCase());
        if (keywords.trim()) expect(phrases[0]).toBe(keywords.trim());
        expect(phrases.includes(`in ${location.trim()}`)).toBe(Boolean(location.trim()));
        expect(params.get('f_TPR')).toBe(posted ? POSTED_WITHIN[posted.canonical] : null);
      },
    );
  });
});
