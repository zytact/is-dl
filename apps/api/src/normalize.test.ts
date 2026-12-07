import { describe, expect, test } from 'vite-plus/test';
import { parsePostedTime } from './normalize.ts';
import { boolean, constantFrom, forAll, integer, record } from './property.ts';

describe('parsePostedTime', () => {
  const now = new Date('2026-08-20T12:00:00.000Z');

  test('resolves every unit LinkedIn uses', () => {
    expect(parsePostedTime('2 seconds ago', now)).toBe('2026-08-20T11:59:58.000Z');
    expect(parsePostedTime('2 minutes ago', now)).toBe('2026-08-20T11:58:00.000Z');
    expect(parsePostedTime('2 hours ago', now)).toBe('2026-08-20T10:00:00.000Z');
    expect(parsePostedTime('2 days ago', now)).toBe('2026-08-18T12:00:00.000Z');
    expect(parsePostedTime('2 weeks ago', now)).toBe('2026-08-06T12:00:00.000Z');
    expect(parsePostedTime('2 months ago', now)).toBe('2026-06-20T12:00:00.000Z');
  });

  test('accepts the singular form', () => {
    expect(parsePostedTime('1 minute ago', now)).toBe('2026-08-20T11:59:00.000Z');
  });

  test('returns null for text it cannot place', () => {
    expect(parsePostedTime('')).toBeNull();
    expect(parsePostedTime('Reposted')).toBeNull();
    expect(parsePostedTime('yesterday')).toBeNull();
  });
});

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const UNIT_SPAN_MS = {
  second: [1000, 1000],
  minute: [60_000, 60_000],
  hour: [HOUR_MS, HOUR_MS],
  day: [DAY_MS, DAY_MS],
  week: [7 * DAY_MS, 7 * DAY_MS],
  month: [28 * DAY_MS, 31 * DAY_MS],
} as const;

describe('parsePostedTime properties', () => {
  const label = record({
    unit: constantFrom('second', 'minute', 'hour', 'day', 'week', 'month'),
    amount: integer(0, 400),
    plural: boolean,
    shout: boolean,
    prefix: constantFrom('', 'Reposted ', '  '),
  });

  test('every unit LinkedIn writes resolves to that many units before now', async () => {
    const now = new Date('2026-08-20T12:00:00.000Z');
    await forAll(label, ({ unit, amount, plural, shout, prefix }) => {
      const text = `${prefix}${amount} ${unit}${plural ? 's' : ''} ago`;
      const parsed = parsePostedTime(shout ? text.toUpperCase() : text, now);
      expect(parsed, text).not.toBeNull();
      const elapsed = now.getTime() - new Date(parsed!).getTime();
      const [shortest, longest] = UNIT_SPAN_MS[unit];
      expect(elapsed).toBeGreaterThanOrEqual(amount * shortest - HOUR_MS);
      expect(elapsed).toBeLessThanOrEqual(amount * longest + HOUR_MS);
    });
  });
});
