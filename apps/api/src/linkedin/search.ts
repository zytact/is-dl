import type { Locator, Page } from 'playwright';
import { CliError } from '../errors.ts';
import { type ScrapeContext, debugShot } from './context.ts';
import { DESCRIPTION_SELECTOR, jobDescription, linkedinJobId, READ_TIMEOUT_MS } from './job.ts';

/** LinkedIn keys every card with the job id, which is also how `cardJobId` reads it. */
const CARD_KEY_PREFIX = 'job-card-component-ref-';

const JOB_CARD_SELECTOR = `div[role="button"][componentkey^="${CARD_KEY_PREFIX}"]`;

const NEXT_PAGE_SELECTOR = '[data-testid="pagination-controls-next-button-visible"]';

/** Where LinkedIn sends a visitor whose session it does not accept. */
const SIGNED_OUT_PATH = /^\/(login|authwall|checkpoint|uas\/login|signup)\b/;

/** The guest search page's "Sign in" button. A signed-in page never links to the login form. */
const SIGNED_OUT_SELECTOR = 'a[href^="https://www.linkedin.com/login"]';

/** Fails with AUTH_REQUIRED when LinkedIn shows the page a signed-out visitor gets. */
export async function assertSignedIn(page: Page): Promise<void> {
  const signedOut =
    SIGNED_OUT_PATH.test(new URL(page.url()).pathname) ||
    (await page.locator(SIGNED_OUT_SELECTOR).count()) > 0;
  if (signedOut) {
    throw new CliError(
      'AUTH_REQUIRED',
      'LinkedIn showed its signed-out page, so the session is no longer valid. Sign in again: run is-dl login, or sign in to LinkedIn in the --cdp browser.',
    );
  }
}

const POLL_INTERVAL_MS = 25;

/** What a card says about its job before it is opened. */
export interface JobCardFacts {
  id: string | null;
  company: string | null;
}

/**
 * The id and company of every card on the page, in card order, so the caller
 * can skip a job before paying for the click and the detail fetch.
 *
 * A field is null when the card does not yield it. That is not fatal: the
 * caller opens the job and reads it from the detail pane as it always has, and
 * only loses the chance to skip it early.
 */
export async function getJobCards(page: Page, ctx: ScrapeContext): Promise<JobCardFacts[]> {
  ctx.onLog('Getting job cards...');

  if (ctx.debug) {
    ctx.onLog(`Waiting up to ${ctx.timeout / 1000}s for job list to load...`);
    await debugShot(ctx, page, 'debug-search-page.png');
  }

  await assertSignedIn(page);

  // An empty search is a valid answer, so it settles the wait as well as a card
  // does. So does the guest page, which no wait would ever turn into a job list.
  await Promise.race([
    page
      .locator(JOB_CARD_SELECTOR)
      .or(page.getByText('No results found'))
      .or(page.locator(SIGNED_OUT_SELECTOR))
      .first()
      .waitFor({ timeout: ctx.timeout }),
    page.waitForURL((url) => SIGNED_OUT_PATH.test(url.pathname), {
      timeout: ctx.timeout,
      waitUntil: 'commit',
    }),
  ]).catch(async (error: unknown) => {
    if (!isTimeoutError(error)) throw error;
    // A redirect to the login form shows no guest button, only its URL.
    await assertSignedIn(page);
    throw new CliError('ERROR', notShown('job list', JOB_CARD_SELECTOR, ctx.timeout));
  });

  await assertSignedIn(page);

  try {
    return await page.locator(JOB_CARD_SELECTOR).evaluateAll(
      (cards: readonly CardElement[], prefix: string) =>
        cards.map((card) => {
          const key = card.getAttribute('componentkey');
          const companyParagraph = card.querySelectorAll('p')[1];
          const company = companyParagraph
            ? (companyParagraph.innerText ?? companyParagraph.textContent ?? '').trim()
            : '';
          return {
            id: key?.startsWith(prefix) ? key.slice(prefix.length) || null : null,
            company: company || null,
          };
        }),
      CARD_KEY_PREFIX,
    );
  } catch (error) {
    await assertSignedIn(page);
    throw error;
  }
}

interface CardElement {
  getAttribute(name: string): string | null;
  querySelectorAll(selectors: string): ArrayLike<CardText>;
}

interface CardText {
  innerText?: string;
  textContent: string | null;
}

async function cardJobId(card: Locator): Promise<string | null> {
  try {
    const key = await card.getAttribute('componentkey', { timeout: READ_TIMEOUT_MS });
    return key?.startsWith(CARD_KEY_PREFIX) ? key.slice(CARD_KEY_PREFIX.length) || null : null;
  } catch {
    return null;
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/** A slow page is the usual cause and a retry often fixes it, so the hint leads with that. */
function notShown(name: string, selector: string, timeoutMs: number): string {
  return `LinkedIn's ${name} did not appear within ${timeoutMs / 1000}s (selector: ${selector}). LinkedIn is often just slow, so retry, or raise --timeout. If it keeps failing, LinkedIn may have changed its page layout.`;
}

/**
 * Polls `ready` from Node rather than injecting a page function, which keeps
 * this project free of DOM types. Returns false on timeout rather than
 * throwing, so what a slow page costs is each caller's decision.
 */
async function pollUntil(
  ready: () => Promise<boolean>,
  page: Page,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await ready()) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }
}

/**
 * Blocks until the detail pane is showing the job that was just clicked, rather
 * than for a fixed interval that is either too long or, on a slow load, wrong.
 *
 * `expected` is the id read off the card. Without one, the best available
 * signal is that the pane moved off whatever it was showing before the click.
 */
async function waitForJobDetails(
  page: Page,
  expected: string | null,
  before: string | null,
  ctx: ScrapeContext,
): Promise<void> {
  const settled = await page
    .waitForURL(
      (url) => {
        const shown = linkedinJobId(url.toString());
        return expected === null ? shown !== null && shown !== before : shown === expected;
      },
      { timeout: ctx.timeout, waitUntil: 'commit' },
    )
    .then(
      () => true,
      (error: unknown) => {
        if (!isTimeoutError(error)) throw error;
        return false;
      },
    );

  const shown = linkedinJobId(page.url());
  if (!settled || !shown) {
    // The extractor decides: it reads whatever job the URL names and rejects
    // a pane with no title.
    if (ctx.debug) ctx.onLog(`Detail pane never settled on job ${expected ?? 'unknown'}`);
    return;
  }

  // The description loads last, so it is the sign the pane is complete.
  await jobDescription(page, shown)
    .waitFor({ timeout: ctx.timeout })
    .catch((error: unknown) => {
      if (!isTimeoutError(error)) throw error;
      ctx.onLog(notShown('job description', DESCRIPTION_SELECTOR, ctx.timeout));
    });
}

export async function clickJobCard(
  page: Page,
  index: number,
  ctx: ScrapeContext,
  expectedJobId: string | null = null,
): Promise<void> {
  const cards = page.locator(JOB_CARD_SELECTOR);
  if (index >= (await cards.count())) throw new Error(`Job card at index ${index} not found`);

  const before = linkedinJobId(page.url());
  await cards.nth(index).click();
  await waitForJobDetails(page, expectedJobId, before, ctx);

  if (ctx.debug) ctx.onLog(`Clicked job card ${index + 1}`);
}

/** The id of the topmost card, which is what tells one results page from the next. */
async function firstCardId(page: Page): Promise<string | null> {
  const first = page.locator(JOB_CARD_SELECTOR).first();
  try {
    return (await first.count()) === 0 ? null : await cardJobId(first);
  } catch {
    return null;
  }
}

/**
 * Blocks until the results list has been replaced. `previous` is the id of the
 * card that was at the top before the click; a list still showing it is the old
 * page, however many cards it now has.
 */
async function waitForNewResults(
  page: Page,
  previous: string | null,
  ctx: ScrapeContext,
): Promise<void> {
  const turned = await pollUntil(
    async () => {
      const id = await firstCardId(page);
      return previous === null ? id !== null : id !== previous;
    },
    page,
    ctx.timeout,
  );

  // A page that never turns over shows up as a repeat of the cards we just
  // read, and those are skipped on their ids, so carrying on is safe.
  if (!turned && ctx.debug) ctx.onLog('Next page never replaced the results list');
}

export async function goToNextPage(page: Page, ctx: ScrapeContext): Promise<boolean> {
  try {
    // LinkedIn swaps in a "-hidden" test id on the last page.
    const nextButton = page.locator(NEXT_PAGE_SELECTOR).first();

    if ((await nextButton.count()) === 0) {
      if (ctx.debug) {
        ctx.onLog('No next page button found');
      }
      return false;
    }

    // Check if button is disabled
    const isDisabled = await nextButton.getAttribute('disabled', {
      timeout: READ_TIMEOUT_MS,
    });
    if (isDisabled !== null) {
      if (ctx.debug) {
        ctx.onLog('Next page button is disabled');
      }
      return false;
    }

    // The first card of the outgoing page, so the wait below can tell a loaded
    // page from the one still on screen.
    const firstCard = await firstCardId(page);

    // Click the button
    await nextButton.click();

    await waitForNewResults(page, firstCard, ctx);

    if (ctx.debug) {
      ctx.onLog('Navigated to next page');
    }

    return true;
  } catch (error) {
    if (ctx.debug) {
      ctx.onLog(`Error going to next page: ${String(error)}`);
    }
    return false;
  }
}
