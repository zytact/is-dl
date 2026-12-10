import {
  checkAbort,
  sameJobType,
  type SourceContext,
  type SourceRunner,
  sourceGate,
} from '../sources.ts';
import { mapConcurrent } from '../concurrent.ts';
import type { JobListing, SearchQuery, YcombinatorOptions } from '../types.ts';
import { fetchDescription, fetchRolePage, type YcPosting } from './api.ts';
import { locationSearchText, minExperienceYears, toJobListing } from './map.ts';

/** After this many listing pages fail in a row, the rest keep a null description. */
const MAX_DESCRIPTION_FAILURES = 3;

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

async function describeCandidates(
  candidates: readonly YcPosting[],
  { onLog, signal }: SourceContext,
): Promise<JobListing[]> {
  let failures = 0;
  let succeeded = false;
  let gaveUp = false;

  const describe = async (posting: YcPosting): Promise<JobListing> => {
    if (gaveUp) return toJobListing(posting, null);
    checkAbort(signal);
    try {
      const description = await fetchDescription(posting, signal);
      failures = 0;
      succeeded = true;
      return toJobListing(posting, description);
    } catch (error) {
      checkAbort(signal);
      failures++;
      const reason = error instanceof Error ? error.message : String(error);
      onLog(`WARNING: no description for listing ${posting.id}: ${reason}`);
      if (failures >= MAX_DESCRIPTION_FAILURES && !gaveUp) {
        gaveUp = true;
        onLog('WARNING: listing pages keep failing, so the rest get no description.');
      }
      return toJobListing(posting, null);
    }
  };

  const probed: JobListing[] = [];
  for (const posting of candidates) {
    if (succeeded || gaveUp) break;
    probed.push(await describe(posting));
  }
  const rest = await mapConcurrent(
    candidates.slice(probed.length),
    DESCRIPTION_CONCURRENCY,
    describe,
  );
  return [...probed, ...rest];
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

  const kept = await describeCandidates(candidates, ctx);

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
