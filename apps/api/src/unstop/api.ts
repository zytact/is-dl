import { boardFormatError, finiteNumber, isRecord } from '../parse.ts';
import type { UnstopOptions } from '../types.ts';

const UNSTOP_SEARCH_URL = 'https://unstop.com/api/public/opportunity/search-result';

/** Above 100 the endpoint silently drops rows. */
const MAX_PER_PAGE = 100;

export interface UnstopJobDetail {
  min_salary?: number | null;
  max_salary?: number | null;
  currency?: string | null;
  pay_in?: string | null;
  paid_unpaid?: string | null;
  show_salary?: number | null;
  not_disclosed?: boolean | null;
  type?: string | null;
  timing?: string | null;
  locations?: string[] | null;
}

export interface UnstopItem {
  id: number;
  title: string;
  /** Registration fees, never compensation. Read `jobDetail` for pay. */
  isPaid?: boolean | null;
  details?: string | null;
  jobDetail?: UnstopJobDetail | null;
  organisation?: { name?: string | null; public_url?: string | null } | null;
  seo_url?: string | null;
  public_url?: string | null;
  approved_date?: string | null;
  updated_at?: string | null;
  locations?: Array<{
    city?: string | null;
    state?: string | null;
    country?: string | null;
  }> | null;
  required_skills?: Array<{
    skill?: string | null;
    pivot?: { ai_generated?: boolean | null } | null;
  }> | null;
}

export interface UnstopPage {
  items: UnstopItem[];
  currentPage: number;
  lastPage: number;
  total: number;
}

function absentOr(value: unknown, check: (present: unknown) => boolean): boolean {
  return value === undefined || value === null || check(value);
}

const isString = (value: unknown) => typeof value === 'string';

const isRecordList = (value: unknown) => Array.isArray(value) && value.every(isRecord);

/** Checks every field the mapper reads, so a changed payload fails here and not deep in mapping. */
function isUnstopItem(value: unknown): value is UnstopItem {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.title === 'string' &&
    [value.details, value.seo_url, value.public_url, value.approved_date, value.updated_at].every(
      (field) => absentOr(field, isString),
    ) &&
    absentOr(value.jobDetail, isRecord) &&
    absentOr(value.organisation, isRecord) &&
    absentOr(value.locations, isRecordList) &&
    absentOr(value.required_skills, isRecordList)
  );
}

export function buildSearchUrl(options: UnstopOptions, page: number): string {
  const params = new URLSearchParams({
    opportunity: options.opportunity,
    oppstatus: 'open',
    page: String(page),
    per_page: String(MAX_PER_PAGE),
  });
  const roles = options.roles?.filter(Boolean);
  if (roles?.length) params.set('roles', roles.join(','));
  return `${UNSTOP_SEARCH_URL}?${params.toString()}`;
}

function parsePage(body: unknown, url: string): UnstopPage {
  const payload = isRecord(body) ? body.data : null;
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw boardFormatError('Unstop', url, '"data" list');
  }
  const items = payload.data;
  if (!items.every(isUnstopItem)) {
    throw boardFormatError('Unstop', url, 'readable "id" and "title" on every listing');
  }
  return {
    items,
    currentPage: finiteNumber(payload.current_page) ?? 1,
    lastPage: finiteNumber(payload.last_page) ?? 1,
    total: finiteNumber(payload.total) ?? items.length,
  };
}

/** The endpoint is under robots.txt `Allow: /api/public/*` and needs no auth. */
export async function fetchPage(
  options: UnstopOptions,
  page: number,
  signal?: AbortSignal,
): Promise<UnstopPage> {
  const url = buildSearchUrl(options, page);
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal });
  if (!response.ok) {
    throw new Error(`Unstop returned ${response.status} ${response.statusText} for ${url}`);
  }
  return parsePage(await response.json(), url);
}
