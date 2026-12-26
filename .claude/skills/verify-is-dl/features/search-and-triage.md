# Search and triage

Search LinkedIn, Unstop, Y Combinator, Wellfound, or any mix of them, normalize the listings, classify pay and location conflicts, apply local filters, merge source results, and save one run.

## Sub-features

- Source selection with `--source linkedin`, `--source unstop`, `--source ycombinator`, `--source wellfound`, or a comma-separated mix. All four are on by default.
- Unstop opportunity and role selection.
- LinkedIn in an already running browser with `--cdp <url|port>`, `IS_DL_CDP` or the `cdp` config key: a new tab in its signed-in profile, closed afterwards, with no session file. A `/api/scrape` body cannot set `cdp`.
- LinkedIn's signed-out page, or a session without the `li_at` cookie, fails the source with exit 3.
- LinkedIn filters for experience level, job type, posting age, location, and remote. Posting age is the `f_TPR` URL parameter. The rest are appended to the keywords as text, for example `software engineer intern, internship, remote, in India`, and LinkedIn interprets that text itself.
- Local Unstop keyword, location, and remote filtering.
- Y Combinator role pages with `--ycombinator-roles`, filtered on fields each listing publishes: `--job-type` against its type, `--remote-only` and `--location` against its location, `--ycombinator-max-experience` against its minimum experience, and `--ycombinator-skip-us-only` against its visa field. Keywords are not matched there.
- `applyUrl` on each Y Combinator job.
- Wellfound role pages with `--wellfound-roles`, read for the place `--location` names as Wellfound's slug, such as `india`, or the remote page for `Remote` or `--remote-only` with no location. Up to 3 pages per role, filtered on fields each listing publishes: `--job-type` against its type, `--remote-only` against its remote flag, and `--wellfound-max-experience` against its minimum years. Keywords are not matched there. Search pages carry no description, so each returned job's description comes from its own job page.
- Unpaid, applied, and seen filtering across sources.
- A company blocklist from the `blocked-companies` config key or `--blocked-companies`, which every source applies while it pages.
- Partial source failure with per-source status in `meta.sources[]`.
- JSON output, explicit output directories, and the default run store.
- AI-agent signals: every job carries `aiAgentSignals` (detected, confidence, requirement strength, tools such as Cursor or Continue, and up to 3 snippets), and `meta.aiAgentSummary` counts them by confidence. The rules live in `apps/api/src/ai-agent-detector.ts`.

## How to get to it (user POV)

Run `is-dl search` with keywords. Unstop, Y Combinator and Wellfound work without authentication. LinkedIn requires one interactive login, which the harness stores outside the run directory so it is reused by every later run, or `--cdp` pointing at a browser that is signed in to LinkedIn.

## Driving it with the CLI harness

Launch the session and pass doctor first, as described in SKILL.md. Keep this proof directory for the dependent runs, applications, and notes recipes.

```bash
D=.agents/skills/verify-is-dl/scripts/drive.sh
EV=".local/verify-evidence/is-dl/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$EV"

$D search -k software --source unstop --unstop-roles software-development --limit 1 --json \
  >"$EV/search.json" 2>"$EV/search.stderr"
printf '%s\n' "$?" >"$EV/search.exit"
```

Y Combinator needs no account. One search costs one request per role page plus one per returned job, so keep `--limit` at 1 to 3 and run the filters in one search:

```bash
$D search -k software --source ycombinator --remote-only --ycombinator-skip-us-only \
  --ycombinator-max-experience 3 --limit 2 --json --verbose \
  >"$EV/ycombinator.json" 2>"$EV/ycombinator.stderr"
printf '%s\n' "$?" >"$EV/ycombinator.exit"

node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); for (const j of v.jobs) console.log([j.jobId, j.companyName, j.jobType, j.locationText, j.pay.kind, j.pay.evidence, j.applyUrl, (j.descriptionText ?? "").length].join(" | "), "\n" + j.requirementsText)' \
  "$EV/ycombinator.json" >"$EV/ycombinator.txt"
```

Wellfound needs no account. One search costs one request per page plus one per returned job, and a page holds about 35 listings, so a limit of 40 reads 2 to 3 pages and up to 40 job pages. Run the paging, filter and blocklist proof in one search, taking a company to block from a first small one:

```bash
$D search -k software --source wellfound -l India --wellfound-max-experience 1 --limit 5 \
  --json --verbose >"$EV/wellfound.json" 2>"$EV/wellfound.stderr"
printf '%s\n' "$?" >"$EV/wellfound.exit"
WF_BLOCK="$(node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(v.jobs[0].companyName)' "$EV/wellfound.json")"

$D search -k software --source wellfound -l India --wellfound-max-experience 1 --limit 40 \
  --blocked-companies "$WF_BLOCK" --json --verbose \
  >"$EV/wellfound-paged.json" 2>"$EV/wellfound-paged.stderr"

$D search -k software --source wellfound -l "Bangalore, India" --limit 2 --json \
  >"$EV/wellfound-bad-place.json"
printf '%s\n' "$?" >"$EV/wellfound-bad-place.exit"
```

LinkedIn needs the stored login and Chromium. Keep `--limit` at 1 to 3, because each job takes about 10 seconds:

```bash
$D search -k "software engineer intern" --source linkedin -l India --remote-only \
  --experience-level Internship --limit 2 --json \
  >"$EV/linkedin.json" 2>"$EV/linkedin.stderr"
printf '%s\n' "$?" >"$EV/linkedin.exit"
```

The signed-out path needs no account. A session file whose `li_at` LinkedIn rejects gets its guest page, and a scratch login dir keeps the real one untouched. Every LinkedIn request then goes out signed out:

```bash
L=$PWD/.local/verify-fake-login; mkdir -p "$L/state/is-dl"
printf '%s' '{"cookies":[{"name":"li_at","value":"rejected","domain":".www.linkedin.com","path":"/","expires":-1,"httpOnly":true,"secure":true,"sameSite":"None"}],"origins":[]}' >"$L/state/is-dl/storageState.json"
IS_DL_VERIFY_LOGIN_DIR=$L .agents/skills/verify-is-dl/scripts/cli.sh search -k "software engineer intern"   --source linkedin --limit 1 --json >"$EV/signed-out.json" 2>"$EV/signed-out.stderr"
printf '%s
' "$?" >"$EV/signed-out.exit"
IS_DL_VERIFY_LOGIN_DIR=$L .agents/skills/verify-is-dl/scripts/cli.sh doctor --json >"$EV/signed-out-doctor.json"
```

For `--cdp`, start a throwaway Chromium with a DevTools port in the background, never inside `$(...)`, which on Git Bash waits for the browser to exit. Then point is-dl at its port:

```bash
P=$PWD/.local/verify-cdp-profile; mkdir -p "$P"
"$(node -p "require('playwright').chromium.executablePath()")" --user-data-dir="$P"   --remote-debugging-port=0 --headless=new --no-first-run about:blank >/dev/null 2>&1 &
until [ -s "$P/DevToolsActivePort" ]; do sleep 0.25; done; PORT=$(head -1 "$P/DevToolsActivePort")
D=.agents/skills/verify-is-dl/scripts/cli.sh
$D doctor --cdp "$PORT" --json >"$EV/cdp-doctor.json"; printf '%s
' "$?" >"$EV/cdp-doctor.exit"
$D search -k intern --source linkedin --limit 1 --cdp "$PORT" --json >"$EV/cdp-search.json"
printf '%s
' "$?" >"$EV/cdp-search.exit"
curl -s "http://127.0.0.1:$PORT/json/list" >"$EV/cdp-tabs.json"
```

Add a rejected `li_at` to that browser with Playwright's `connectOverCDP` and `addCookies` to reach LinkedIn's signed-out page through CDP. A real CDP search needs a browser signed in to LinkedIn, such as the job-apply skill's hidden Helium, whose port is the first line of its profile's `DevToolsActivePort`. It spends the account, so run one search at `--limit 1` and stop at the first exit 3. Close the throwaway browser through CDP `Browser.close` and delete `$P`.

`--timeout <ms>` bounds the LinkedIn navigation and every wait after it: the job list, the detail pane, the description and the page turn. To prove a change to it, run the LinkedIn recipe once with `--limit 1 --timeout 60000 --debug --verbose`. A value that is not positive needs no network, so prove the rejection on Unstop:

```bash
$D search -k software --source unstop --timeout 0 --json >"$EV/timeout-zero.json"
printf '%s\n' "$?" >"$EV/timeout-zero.exit"
$D search -k software --source unstop --limit 1.5 --json >"$EV/limit-fraction.json"
printf '%s\n' "$?" >"$EV/limit-fraction.exit"
```

Both exit 2. The second says `--limit must be a positive whole number, got "1.5".` A fraction used to pass and let each source return one job more than the limit.

The blocklist needs a company the live corpus is showing right now, so take one from a first search and block it in a second. `--verbose` keeps the log on stderr next to `--json`:

```bash
BLOCK="$(node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(v.jobs[0].companyName)' "$EV/search.json")"

$D search -k software --source unstop --unstop-roles software-development --limit 3 \
  --blocked-companies "$BLOCK" --json --verbose \
  >"$EV/blocked.json" 2>"$EV/blocked.stderr"
printf '%s\n' "$?" >"$EV/blocked.exit"

$D config set blocked-companies "$BLOCK" --json >"$EV/blocked-config-set.json"
$D search -k software --source unstop --unstop-roles software-development --limit 3 --json --verbose \
  >"$EV/blocked-config.json" 2>"$EV/blocked-config.stderr"
$D search -k software --source unstop --unstop-roles software-development --limit 3 \
  --blocked-companies "" --json --verbose \
  >"$EV/blocked-cleared.json" 2>"$EV/blocked-cleared.stderr"
$D config set blocked-companies "" --json >"$EV/blocked-config-restore.json"
```

For LinkedIn, run the LinkedIn recipe once with `--limit 5`, take `BLOCK` from the company that fills the most of its jobs, and run it again with `--blocked-companies "$BLOCK" --verbose`.

### Proof

Exit code is 0. `search.json` has `ok: true`, one saved `path`, and at least one job when the live corpus contains a match. The Unstop entry in `meta.sources[]` has `status: "ok"`, and every returned job has `source: "unstop"`. The file at `path` exists and contains the same run data.

The signed-out run exits 3 within seconds with `LinkedIn showed its signed-out page`, not the job-list timeout, because LinkedIn's script sends the search page to `/authwall` about a second after it loads and that URL ends the job-list wait, and the saved session no longer holds `li_at`, so `signed-out-doctor.json` fails the `session` check with exit 3, or 4 when Tectonic or pdftotext is missing too. With no `li_at`, a search exits 3 before Chromium starts with `No LinkedIn login stored`. Against a browser with no `li_at`, `cdp-doctor` has `browser` ok, `session` failed and the same exit code, and `cdp-search` exits 3 with `is not signed in to LinkedIn`. `cdp-tabs.json` lists the same pages as before the search, and the browser is still running. `doctor --cdp 1` exits 4 with `No browser answered at 1`.

For the timeout run, stderr has `Waiting up to 60s for job list to load...`. Without `--timeout` it says `30s`. `timeout-zero.exit` is 2, and the JSON error says `--timeout must be a positive number, got "0".`

For the LinkedIn recipe, the exit code is 0 and `meta.sources[]` has a `linkedin` entry with `status: "ok"`. Each job has a non-null `jobId`, `title`, `companyName`, `locationText` and `descriptionText`. No `descriptionText` ends with `… more`, the label of LinkedIn's expand button. Assert the shape and a bounded count, not particular jobs.

A company without a LinkedIn page has a different top card, so prove that layout as well when a change touches the detail pane. Put such a company's name in the keywords. A saved run names one wherever `companyName` is set and `companyUrl` is null. Runs saved before the fix for issue #38 have both null for these listings, so there the company has to come from the listing's description:

```bash
$D search -k "<company> <job title>" --source linkedin -l India --limit 3 --json \
  >"$EV/linkedin-pageless.json" 2>"$EV/linkedin-pageless.stderr"
printf '%s\n' "$?" >"$EV/linkedin-pageless.exit"
```

Its job has a non-null `companyName`, `locationText` and `postedAtText` with a null `companyUrl`. Any other job in the run with a non-null `companyUrl` covers the usual layout. Without one, the recipe above covers it.

The pills under the title become `jobType`, and a pay pill also decides `pay`. Prove both when a change touches the detail pane. A US internship search shows pay pills and the "I'm interested" button more often than an India one, and 10 listings are enough to meet both:

```bash
$D search -k "software engineer intern" --source linkedin -l "United States" --remote-only \
  --experience-level Internship --posted-within "Past week" --limit 10 --json \
  >"$EV/linkedin-pills.json" 2>"$EV/linkedin-pills.stderr"
printf '%s\n' "$?" >"$EV/linkedin-pills.exit"

node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); for (const j of v.jobs) console.log([j.jobId, j.companyName, j.jobType, j.pay.kind, j.pay.evidence].join(" | "))' \
  "$EV/linkedin-pills.json" >"$EV/linkedin-pills.txt"
```

Every `jobType` is pills joined by `·`, such as `Remote · Internship` or `$18.75/hr - $22.25/hr · Remote · Internship`, and none holds a button label such as `I’m interested` or `Show all`. Most listings have a workplace or employment type pill, so a run where every `jobType` is null means the pill row has moved. A job whose `jobType` starts with an amount per period has `pay.kind: "paid"` and that pill as `pay.evidence`. If the run has no pay pill, search again with that kind of company in the keywords, or say that the pay half went unproven.

For Y Combinator, `meta.sources[]` has `ycombinator` with `status: "ok"` and a count at most the limit. Every job has `source: "ycombinator"`, a `jobUrl` under `https://www.ycombinator.com/companies/`, an `applyUrl` on `account.ycombinator.com`, a nonempty `descriptionText`, and a `locationText` containing `Remote`. Its `requirementsText` carries the filtered fields: no `Visa:` line says `US citizen/visa only`, and no `Experience:` line asks for more than 3 years. A listing with a salary range has `pay.kind: "paid"`, the range as `pay.evidence`, and the figures in `pay.amount`. Stderr has `software-engineer: <n> listings.` and `Kept <n> of <n> listings.`

For Wellfound, `meta.sources[]` has `wellfound` with `status: "ok"` and a count at most the limit. Every job has `source: "wellfound"`, a `jobUrl` under `https://wellfound.com/jobs/`, a `companyUrl` under `https://wellfound.com/company/`, a nonempty `descriptionText`, a `postedAtText` such as `5 days ago`, and a `jobType` such as `Full-time`. No `Experience:` line in `requirementsText` asks for more than 1 year. A listing whose `compensation` has a salary has `pay.kind: "paid"`, the full compensation as `pay.evidence`, and yearly figures in `pay.amount`, with lakhs expanded, so `₹9.6L – ₹12L` is INR 960000 to 1200000. `wellfound.stderr` has `Place: india` and `software-engineer page 1 of <n>: <n> listings.` `wellfound-paged.stderr` has page lines for pages 1 to 3 at most, `Kept <n> of <n> listings read.` and `Skipped <n> from blocked companies:` naming `$WF_BLOCK`, and no job in it has that company. `wellfound-bad-place.exit` is 2, and the error says `Wellfound has no page at .../role/l/software-engineer/bangalore-india, it redirects to https://wellfound.com/role/software-engineer`.

For the blocklist, no job in `blocked.json` or `blocked-config.json` has the blocked `companyName`, and each stderr has `Skipped <n> from blocked companies: <names>.` naming it. The source count in `meta.sources[]` still reaches the limit when the corpus has enough other listings. `blocked-cleared.stderr` has no such line, and the company may be back in `blocked-cleared.json`. On LinkedIn, also count the `Processing job` lines in stderr: there is one per returned job, which shows that a blocked card was never opened.

For AI-agent signals, `meta.aiAgentSummary.detectedCount` equals the number of jobs with `aiAgentSignals.detected: true`, and stderr has `AI agent signals: <n> detected (<n> high, <n> medium, <n> low)`. Live listings rarely name a coding agent, so a run with none detected is normal. To prove a rule change, run the detector over the saved jobs and a few hand-written requirement lines, once with the default branch's `ai-agent-detector.ts` and once with this tree's, and diff the two outputs. `node` runs the `.ts` file directly. Only the lines the change targets may differ.

For multi-source behavior, prove each entry in `meta.sources[]`. Exit 0 alone is insufficient because partial failure is normal.

## Gotchas

- `--limit` applies to each source and counts listings that passed `known` and the company blocklist.
- Exit 5 means the search was interrupted by SIGINT or SIGTERM, and nothing else does. A source failing with an error that mentions an abort, such as Playwright's `net::ERR_ABORTED`, fails only that source and leaves the others in `meta.sources[]`.
- Y Combinator ignores the keywords. A role page is the category, about 35 listings with no further pages, and `--remote-only` reads the role's own `/remote` page, which is a different set. A search for a role with few matches returns fewer than the limit.
- Y Combinator writes countries as codes, such as `Bengaluru, KA, IN / Remote (IN)`. `--location India` matches because the source spells out the code that closes each place. A US state code closes a place with no country, so `San Francisco, CA` also matches `--location Canada`.
- `--job-type` also reaches LinkedIn as query text, so `--job-type Internship` narrows both boards.
- A Y Combinator listing page that fails logs `WARNING: no description for listing <id>` and keeps the job with a null `descriptionText`. Three in a row stop the description requests. A role page that fails, or has no `data-page` or `jobPostings`, fails the source with `Y Combinator may have changed its page format.` Both need Y Combinator to fail, so neither has a live recipe.
- Wellfound ignores the keywords, and `--location` is a page slug rather than a filter. `India` reads `/role/l/<role>/india`. A name Wellfound has no page for, such as `Bangalore, India`, fails the source with exit 2 instead of reading the broader page Wellfound redirects to. In a mixed search that marks only `wellfound` failed.
- A Wellfound listing with no minimum experience counts as 0 years, so it passes `--wellfound-max-experience`. Senior roles with the field empty do get through.
- Wellfound blocking shows as `Wellfound blocked the request for <url> (HTTP 403)`, or `(a Cloudflare challenge page)`. A page with no `__NEXT_DATA__` or no search results fails with `Wellfound may have changed its page format.` Both need Wellfound to change, so neither has a live recipe.
- A Wellfound job page that fails, or has no JSON-LD `JobPosting`, logs `WARNING: no description for listing <id>` and keeps the job with a null `descriptionText`. Three in a row stop the description requests. It needs Wellfound to fail, so it has no live recipe.
- A job skipped as seen or applied is not counted again as blocked, so prove the blocklist without `--exclude-seen`.
- Y Combinator `postedAtIso` is approximate. The board publishes an age such as `about 7 hours`, not a date.
- A blocklist entry matches a company whose name contains it as whole words, ignoring case and punctuation. `UM IT` blocks `UM IT Solutions` and leaves `Premium IT` alone.
- `--blocked-companies` and `config set blocked-companies` split on commas. A name with a comma in it becomes two entries, so write it into the TOML array by hand. An empty value clears the list.
- The blocklist line is a log line. With `--json` it appears on stderr only when `--verbose` is also passed, and the saved run does not record the list.
- LinkedIn reads a card's company from the card's second paragraph. If a blocked company shows up in the `Processing job` lines, that read has drifted, and the source drops the job after opening it instead.
- `--out -` prints data but bypasses saved runs and the seen ledger.
- `Continue` counts as the tool only when a coding tool such as Cursor, Copilot, VS Code or an IDE sits within 70 characters of it, as a whole word. `continue.dev` always counts. `mouse cursor` never counts, even when `mouse` falls just outside those 70 characters.
- A LinkedIn pay pill is an amount per period in any currency, such as `30K GBP/yr`. It classifies the listing as `paid` ahead of anything the description says, and the rupee token ceiling does not apply to it.
- LinkedIn exit 3 means a session is required: no `li_at`, or LinkedIn served its signed-out page. Replace it with `scripts/login.sh` in a TTY, or sign in in the `--cdp` browser.
- A rejected `li_at` passes doctor, since doctor only reads the cookie. The first search that meets the signed-out page makes LinkedIn delete it, and doctor fails after that.
- Login and search run the full Chromium build in both modes and send its headed user agent. A run that differs between them, such as `HeadlessChrome` in one, is the identity drift that got sessions revoked.
- LinkedIn ignores the `location`, `f_WT`, `f_E`, `f_JT` and `sortBy` URL parameters since its redesign. A search with no `-l` uses the LinkedIn account's last searched location, so results may not match the location you expect. A location such as "Worldwide" can resolve to a specific country.
- A LinkedIn job list that never appears within `--timeout` fails the source with `LinkedIn's job list did not appear within 30s (selector: ...). LinkedIn is often just slow, so retry, or raise --timeout. If it keeps failing, LinkedIn may have changed its page layout.` A slow page is the usual cause, and `-l Europe` hits it most. Forcing one would mean looping live searches, so it has no live recipe. A missing job description logs a warning to stderr and keeps the job with a null `descriptionText`. When no job in the run has one, the source fails with `None of the <n> LinkedIn listings had a description (selector: ...)`, so a LinkedIn-only search exits 1 and a mixed search marks `linkedin` failed in `meta.sources[]`. The description hook reads the English "About the job" heading, so an account set to another language hits that failure. The description failures need LinkedIn to change, so they have no live recipe.
- A LinkedIn detail pane that never shows its title leaves the job out of the run, with `Error processing job <n>: The detail pane for job <id> did not load` on stderr. The job is not marked seen, so a later search opens it again. Five in a row end the source. This needs LinkedIn to fail a load, so it has no live recipe.
- `--exclude-unpaid` runs after the source limits, so the final count can be lower. Source counts in `meta.sources[]` precede this final filter.
- Unstop, Y Combinator and Wellfound are live data. Assert schema, source status, filters, and bounded counts rather than a particular job title or id.
- Search never applies for a job.
