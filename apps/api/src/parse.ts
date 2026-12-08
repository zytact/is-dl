import { CliError } from './errors.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export const CURRENCY: Record<string, string> = { $: 'USD', '£': 'GBP', '€': 'EUR', '₹': 'INR' };

/** A job board's internal format moved, so the reader names the field it could not find. */
export function boardFormatError(board: string, url: string, missing: string): CliError {
  return new CliError(
    'ERROR',
    `${board}'s page at ${url} has no ${missing}. ${board} may have changed its page format.`,
  );
}
