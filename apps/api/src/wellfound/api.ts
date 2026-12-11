import { CliError } from '../errors.ts';
import { htmlToText } from '../html.ts';
import { boardFormatError, finiteNumber, isRecord, text } from '../parse.ts';

export const WF_ORIGIN = 'https://wellfound.com';

/** One `JobListingSearchResult` with its startup folded in, keeping only the fields the source reads. */
export interface WfListing {
  id: string;
  slug: string;
  title: string | null;
  /** Lowercase, as in "full-time" or "internship". */
  jobType: string | null;
  /** Unix seconds. */
  liveStartAt: number | null;
  locationNames: string[];
  remote: boolean;
  acceptedRemoteLocationNames: string[];
  /** Salary and equity joined by a bullet, as in "₹9.6L – ₹12L • No equity". */
  compensation: string | null;
  yearsExperienceMin: number | null;
  yearsExperienceMax: number | null;
  companyName: string | null;
  companySlug: string | null;
  companyConcept: string | null;
}

export interface WfPage {
  listings: WfListing[];
  pageCount: number;
}

/** Where a search page looks. A location is Wellfound's own slug, such as "india" or "bangalore". */
export type Place =
  | { kind: 'everywhere' }
  | { kind: 'remote' }
  | { kind: 'location'; slug: string };

export function searchPageUrl(role: string, place: Place, page: number): string {
  const path =
    place.kind === 'remote'
      ? `/role/r/${role}`
      : place.kind === 'location'
        ? `/role/l/${role}/${place.slug}`
        : `/role/${role}`;
  return `${WF_ORIGIN}${path}${page > 1 ? `?page=${page}` : ''}`;
}

export function jobPageUrl(listing: Pick<WfListing, 'id' | 'slug'>): string {
  return `${WF_ORIGIN}/jobs/${listing.id}-${listing.slug}`;
}

function formatError(url: string, missing: string) {
  return boardFormatError('Wellfound', url, missing);
}

function blockedError(url: string, reason: string): CliError {
  return new CliError(
    'ERROR',
    `Wellfound blocked the request for ${url} (${reason}). Its Cloudflare check now guards the search pages, so try again later.`,
  );
}

function throwIfChallenge(html: string, url: string): void {
  if (/challenge-platform|<title>Just a moment/i.test(html)) {
    throw blockedError(url, 'a Cloudflare challenge page');
  }
}

function texts(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.flatMap((item) => text(item) ?? []))] : [];
}

/** Apollo normalizes nested objects into `{ __ref: "Type:id" }` pointers. */
function deref(state: Record<string, unknown>, value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || typeof value.__ref !== 'string') return null;
  const target = state[value.__ref];
  return isRecord(target) ? target : null;
}

/** Null without an id and a slug, the two fields the job URL is built from. */
function readListing(
  value: Record<string, unknown>,
  startup: Record<string, unknown>,
): WfListing | null {
  const id = text(value.id);
  const slug = text(value.slug);
  if (id === null || slug === null || !/^\d+$/.test(id) || !/^[a-z0-9-]+$/.test(slug)) return null;

  const companySlug = text(startup.slug);
  return {
    id,
    slug,
    title: text(value.title),
    jobType: text(value.jobType),
    liveStartAt: finiteNumber(value.liveStartAt),
    locationNames: texts(value.locationNames),
    remote: value.remote === true,
    acceptedRemoteLocationNames: texts(value.acceptedRemoteLocationNames),
    compensation: text(value.compensation),
    yearsExperienceMin: finiteNumber(value.yearsExperienceMin),
    yearsExperienceMax: finiteNumber(value.yearsExperienceMax),
    companyName: text(startup.name),
    companySlug: companySlug && /^[a-z0-9-]+$/.test(companySlug) ? companySlug : null,
    companyConcept: text(startup.highConcept),
  };
}

/**
 * The page is a Next.js app that ships its Apollo cache in `__NEXT_DATA__`.
 * The search result lists startups, and each startup lists its open jobs.
 * It is an internal format, so each read is checked.
 */
export function parseSearchPage(html: string, url: string): WfPage {
  const script = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) {
    throwIfChallenge(html, url);
    throw formatError(url, '"__NEXT_DATA__" script');
  }

  let data: unknown;
  try {
    data = JSON.parse(script);
  } catch {
    throw formatError(url, 'readable JSON in "__NEXT_DATA__"');
  }
  const pageProps = isRecord(data) && isRecord(data.props) ? data.props.pageProps : null;
  const apollo = isRecord(pageProps) ? pageProps.apolloState : null;
  const state = isRecord(apollo) && isRecord(apollo.data) ? apollo.data : null;
  if (state === null) throw formatError(url, 'Apollo state');

  const query = isRecord(state.ROOT_QUERY) ? state.ROOT_QUERY.talent : null;
  const results = isRecord(query)
    ? Object.entries(query).find(([key]) => key.startsWith('seoLandingPageJobSearchResults('))?.[1]
    : null;
  if (!isRecord(results) || !Array.isArray(results.startups)) {
    throw formatError(url, 'job search results');
  }

  const listings = results.startups.flatMap((ref) => {
    const startup = deref(state, ref);
    if (startup === null) throw formatError(url, 'startup behind every result');
    const jobs = Array.isArray(startup.highlightedJobListings)
      ? startup.highlightedJobListings
      : [];
    return jobs.map((jobRef) => {
      const job = deref(state, jobRef);
      const listing = job && readListing(job, startup);
      if (!listing) throw formatError(url, '"id" and "slug" on every listing');
      return listing;
    });
  });
  return { listings, pageCount: finiteNumber(results.pageCount) ?? 1 };
}

function readJsonLd(script: string): unknown {
  try {
    return JSON.parse(script);
  } catch {
    return null;
  }
}

/**
 * Search pages carry no description, so it comes from the job's own page,
 * which publishes it as HTML in a schema.org `JobPosting`.
 */
export function parseJobPage(html: string, url: string): string | null {
  const posting = [
    ...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
  ]
    .map(([, script = '']) => readJsonLd(script))
    .find(
      (data): data is Record<string, unknown> => isRecord(data) && data['@type'] === 'JobPosting',
    );
  if (posting === undefined) {
    throwIfChallenge(html, url);
    throw formatError(url, '"JobPosting" data');
  }
  const description = text(posting.description);
  return description ? htmlToText(description) || null : null;
}

/**
 * Redirects are refused: Wellfound answers an unknown role or location with a
 * 303 to a broader page, which would quietly search the wrong thing.
 */
async function fetchHtml(
  url: string,
  redirectError: (target: string) => Error,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(url, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
    signal,
  });
  if (response.status >= 300 && response.status < 400) {
    throw redirectError(response.headers.get('location') ?? 'nowhere');
  }
  if (response.headers.get('cf-mitigated') || [403, 429].includes(response.status)) {
    throw blockedError(url, `HTTP ${response.status}`);
  }
  if (!response.ok) {
    throw new Error(`Wellfound returned ${response.status} ${response.statusText} for ${url}`);
  }
  return response.text();
}

export async function fetchSearchPage(
  role: string,
  place: Place,
  page: number,
  signal?: AbortSignal,
): Promise<WfPage> {
  const url = searchPageUrl(role, place, page);
  const redirectError = (target: string) =>
    new CliError(
      'USAGE',
      `Wellfound has no page at ${url}, it redirects to ${target}. Check the role and location slugs, such as software-engineer and india.`,
    );
  return parseSearchPage(await fetchHtml(url, redirectError, signal), url);
}

export async function fetchDescription(
  listing: WfListing,
  signal?: AbortSignal,
): Promise<string | null> {
  const url = jobPageUrl(listing);
  const redirectError = (target: string) =>
    new Error(`Wellfound redirects ${url} to ${target} instead of showing the job`);
  return parseJobPage(await fetchHtml(url, redirectError, signal), url);
}
