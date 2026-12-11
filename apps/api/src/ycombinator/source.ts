import {
  checkAbort,
  describeEach,
  sameJobType,
  type SourceContext,
  type SourceRunner,
  sourceGate,
} from '../sources.ts';
import { mapConcurrent } from '../concurrent.ts';
import type { JobListing, SearchQuery, YcombinatorOptions } from '../types.ts';
import { fetchDescription, fetchRolePage, type YcPosting } from './api.ts';
import { locationSearchText, minExperienceYears, toJobListing } from './map.ts';

/**
 * Every check reads a field the listing publishes. Keywords are not matched:
 * the role page is the category, and the description only arrives with a
 * second request per listing.
 */
function matches(posting: YcPosting, query: SearchQuery, options: YcombinatorOptions): boolean {
  const location = posting.location ?? '';
  if (query.remoteOnly && !/\bremote\b/i.test(location)) return false;
  if (!locationSearchText(location).includes(query.location.trim().toLowerCase())) return false;

  const type = posting.type ?? '';
  if (options.jobType?.length && !options.jobType.some((wanted) => sameJobType(wanted, type))) {
    return false;
  }
  if (options.skipUsOnly && /\bonly\b/i.test(posting.visa ?? '')) return false;
  if (options.maxExperience === undefined) return true;
  return (minExperienceYears(posting.minExperience) ?? 0) <= options.maxExperience;
}

const ROLE_PAGE_CONCURRENCY = 4;
const DESCRIPTION_CONCURRENCY = 8;

async function fetchPostings(
  roles: readonly string[],
  remoteOnly: boolean,
  { onLog, signal }: SourceContext,
): Promise<Map<number, YcPosting>> {
  checkAbort(signal);
  const pages = await mapConcurrent(roles, ROLE_PAGE_CONCURRENCY, (role) =>
    fetchRolePage(role, remoteOnly, signal),
  );
  const postings = new Map<number, YcPosting>();
  for (const [index, role] of roles.entries()) {
    const page = pages[index] ?? [];
    for (const posting of page) if (!postings.has(posting.id)) postings.set(posting.id, posting);
    onLog(`${role}: ${page.length} listings.`);
  }
  return postings;
}

async function scrape(
  query: SearchQuery,
  options: YcombinatorOptions,
  ctx: SourceContext,
): Promise<JobListing[]> {
  const { onLog } = ctx;
  onLog(`Roles: ${options.roles.join(', ')}`);
  onLog('Keywords are not matched here. The roles pick the category.');

  const postings = await fetchPostings(options.roles, query.remoteOnly ?? false, ctx);

  const gate = sourceGate(query, 'ycombinator');
  const candidates: YcPosting[] = [];
  for (const posting of postings.values()) {
    if (candidates.length >= query.limit) break;
    if (gate.skip(String(posting.id), posting.companyName) || !matches(posting, query, options)) {
      continue;
    }
    candidates.push(posting);
  }

  const descriptions = await describeEach(
    candidates,
    DESCRIPTION_CONCURRENCY,
    (posting) => fetchDescription(posting, ctx.signal),
    ctx,
  );
  const kept = candidates.map((posting, i) => toJobListing(posting, descriptions[i] ?? null));

  onLog(`Kept ${kept.length} of ${postings.size} listings.`);
  gate.report(onLog);
  return kept;
}

export function ycombinatorSource(options: YcombinatorOptions): SourceRunner {
  return {
    source: 'ycombinator',
    run: (query, ctx) => scrape(query, options, ctx),
  };
}
