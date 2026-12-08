import { expect, test } from 'vite-plus/test';
import { camel, SEARCH_FIELDS } from './config.ts';
import { CliError } from './errors.ts';
import { array, constantFrom, forAll, oneOf, record, string } from './property.ts';
import { readSearchBody } from './search.ts';
import { JOB_SOURCES } from './types.ts';

test('a body reads like the search flags, and an empty field still counts', () => {
  expect(
    readSearchBody({
      keywords: 'developer',
      location: '',
      limit: 5,
      sources: 'linkedin, unstop',
      unstopRoles: ['software-development'],
      experienceLevel: '',
      blockedCompanies: 'Mill, Other Mill',
      debug: true,
      excludeSeen: true,
    }),
  ).toEqual({
    flags: {
      keywords: 'developer',
      location: '',
      limit: 5,
      sources: ['linkedin', 'unstop'],
      unstopRoles: ['software-development'],
      experienceLevel: [],
      blockedCompanies: ['Mill', 'Other Mill'],
      debug: true,
    },
    triage: { excludeUnpaid: false, excludeApplied: false, excludeSeen: true },
  });
});

test.each([
  [{ keywords: 'x', limit: '5' }, '"limit" must be a number.'],
  [{ keywords: 'x', excludeSeen: 'yes' }, '"excludeSeen" must be a boolean.'],
  [{ keywords: 'x', outDir: '/tmp' }, 'Unknown field "outDir"'],
  [{ keywords: 'x', cdp: '9222' }, 'Unknown field "cdp"'],
  [{ keywords: 'x', sources: ['monster'] }, 'Unknown source "monster"'],
  [{ keywords: 'x', unstopOpportunity: 'gigs' }, 'Unknown Unstop opportunity "gigs"'],
  [[], 'The request body must be a JSON object.'],
])('rejects %j', (body, message) => {
  expect(() => readSearchBody(body)).toThrow(CliError);
  expect(() => readSearchBody(body)).toThrow(message);
});

test('a list field reads the same from a JSON array as from its comma-joined text', async () => {
  const listFields = Object.entries(SEARCH_FIELDS)
    .filter(([key, type]) => type === 'string[]' && key !== 'sources')
    .map(([key]) => camel(key));
  const body = oneOf(
    record({
      field: constantFrom(...listFields),
      items: array(string(constantFrom('a', 'B', ' ', '-', 'x y'), { maxLength: 4 }), {
        maxLength: 4,
      }),
    }),
    record({
      field: constantFrom('sources'),
      items: array(constantFrom(...JOB_SOURCES, ' unstop ', ' '), { maxLength: 4 }),
    }),
  );
  await forAll(body, ({ field, items }) => {
    const expected = { [field]: items.map((item) => item.trim()).filter(Boolean) };
    expect(readSearchBody({ [field]: items }).flags).toEqual(expected);
    expect(readSearchBody({ [field]: items.join(',') }).flags).toEqual(expected);
  });
});
