import { expect, test } from 'vite-plus/test';
import { array, constantFrom, forAll, integer, oneOf, record } from '../property.ts';
import { hasLinkedInLogin } from './browser.ts';

const NOW = Date.UTC(2026, 10, 16);
const DAY = 86_400;

test.each([
  [
    'an unexpired li_at',
    [{ name: 'li_at', domain: '.www.linkedin.com', expires: NOW / 1000 + DAY }],
    true,
  ],
  ['a session li_at', [{ name: 'li_at', domain: '.www.linkedin.com', expires: -1 }], true],
  [
    'an expired li_at',
    [{ name: 'li_at', domain: '.www.linkedin.com', expires: NOW / 1000 - DAY }],
    false,
  ],
  [
    'only tracking cookies, as LinkedIn leaves after revoking',
    [{ name: 'bcookie', domain: '.linkedin.com', expires: -1 }],
    false,
  ],
  ['an li_at for another site', [{ name: 'li_at', domain: 'example.com', expires: -1 }], false],
])('a jar with %s is signed in: %s', (_, cookies, expected) => {
  expect(hasLinkedInLogin(cookies, NOW)).toBe(expected);
});

test('a jar is signed in exactly when a live li_at belongs to linkedin.com or a subdomain', async () => {
  const cookie = record({
    name: constantFrom('li_at', 'li_rm', 'bcookie', 'LI_AT'),
    domain: constantFrom(
      'linkedin.com',
      '.linkedin.com',
      '.www.linkedin.com',
      'notlinkedin.com',
      '.linkedin.com.evil.io',
      'example.com',
    ),
    expires: oneOf(constantFrom(-1), integer(NOW / 1000 - DAY, NOW / 1000 + DAY)),
  });
  await forAll(array(cookie, { maxLength: 4 }), (cookies) => {
    const signedIn = cookies.some(({ name, domain, expires }) => {
      const labels = domain.replace(/^\./, '').split('.');
      const live = expires === -1 || expires * 1000 > NOW;
      return name === 'li_at' && labels.slice(-2).join('.') === 'linkedin.com' && live;
    });
    expect(hasLinkedInLogin(cookies, NOW)).toBe(signedIn);
  });
});
