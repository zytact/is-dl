import { describe, expect, test } from 'vite-plus/test';
import { parsePostedTime } from './normalize.ts';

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
