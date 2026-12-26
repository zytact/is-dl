# Website

The React interface for configuring a search, watching logs, aborting work, and inspecting or exporting saved results.

## Sub-features

- Select LinkedIn, Unstop, Y Combinator and Wellfound, the Unstop opportunity type and roles, the Y Combinator roles, experience ceiling, and US-only visa filter, and the Wellfound roles and experience ceiling.
- Enter search filters and start a scrape.
- Watch SSE status and logs, then abort an active scrape.
- Navigate between Terminal and Payloads.
- List runs, open the inspector, switch jobs, download, export, and delete.
- Show failed source details, AI-agent signals, compensation, and pay evidence, and an `APPLY_LINK` button on a job that carries `applyUrl`.
- Filter inspector jobs by source and AI confidence.

## How to get to it (user POV)

Launch the verification session and open `$IS_DL_VERIFY_WEB_URL`. `Terminal` contains the form and log panel. `Payloads` contains saved runs.

## Driving it with the browser harness

Use `scripts/browser.mjs` against the dedicated Chromium that launch started:

1. Capture the empty Terminal page.
2. Run `click-text` against the pressed source buttons and `LinkedIn`, then again with `Y Combinator` and with `Wellfound`, and confirm all three `aria-pressed` values are false. Leave `Unstop` selected.
3. Fill `#keywords` with `software` and `#limit` with `1`.
4. Click `INITIATE_SEQUENCE` and capture the started state. `EXECUTING...` can be brief for a small search.
5. Wait for visible `SCRAPE FINISHED` and `SYS: ONLINE`.
6. Click `Payloads`, wait for `DATA_REPOSITORIES`, and capture the new row.
7. Use `click-text` on `tbody td:nth-child(2) > span:first-child` with `software`, wait for `INSPECTOR_PROTOCOL`, and capture its source and record count.

For a Y Combinator search, deselect `LinkedIn` and `Unstop` instead. The `Y COMBINATOR` panel then holds the role buttons, `#ycombinatorMaxExperience`, and the `YC_SKIP_US_ONLY` flag joins the FLAGS panel. Set the limit to 2, run it, open the run in the inspector, and capture the job detail with its `APPLY_LINK` button.

For a Wellfound search, deselect `LinkedIn`, `Unstop` and `Y Combinator`. The `WELLFOUND` panel then holds the role buttons and `#wellfoundMaxExperience`. Fill `#keywords` with `software`, `#location` with `India`, `#limit` with 2 and `#wellfoundMaxExperience` with 1. The form requires keywords even though Wellfound ignores them, and with `#keywords` empty `INITIATE_SEQUENCE` does nothing. Run it and capture the inspector's job detail. Its `PAYLOAD_DESCRIPTION` heading appears only when the job has a description. The detail column scrolls on its own, so bring it into view before a viewport `shot`: `node "$B" eval "$U" "((h) => h ? (h.scrollIntoView(), 'shown') : 'none')([...document.querySelectorAll('h3')].find((h) => h.textContent.includes('PAYLOAD_DESCRIPTION')))"` prints `shown`, or `none` when the heading is missing. A job with a rupee salary shows `INR 960,000 - 1,200,000 / ANNUALLY` style figures above its compensation text.

### Proof

The before-and-after screenshots show the real clicks and resulting screens. The page text reaches `SCRAPE FINISHED`, then the results screen and inspector show the saved run. `/api/results` contains the displayed run, and its saved file exists in the isolated run store.

## Gotchas

- All four sources start selected. Deselect LinkedIn for an account-free proof.
- The Y Combinator panel and the `YC_SKIP_US_ONLY` flag exist only while `Y Combinator` is pressed. With no role pressed the panel says `PICK AT LEAST ONE ROLE` and `INITIATE_SEQUENCE` is disabled.
- The Wellfound panel exists only while `Wellfound` is pressed, and with no role pressed it says `PICK AT LEAST ONE ROLE` and `INITIATE_SEQUENCE` is disabled.
- `APPLY_LINK` opens Y Combinator's sign-in. Capture it, never follow it.
- The fonts ship with the website, so a page load makes no request outside its own origin. Any other host in the network log is a regression.
- The website calls `/api` on its own origin. Vite dev and preview forward it to `IS_DL_API_URL`, else `http://localhost:3000`.
- Search completion is asynchronous. Waiting only for the POST response proves nothing about the result.
- Result rows fade in over 0.15s with a 0.02s stagger capped at ten rows, so the whole list settles within half a second however many runs there are. Switching between the list and inspector or between jobs is immediate with no blocking exit transition, and opened runs are cached in an in-memory 16-entry LRU pruned on list refresh and delete.
- Row action icons have stable `title` values. Prefer them over coordinates.
- `click-text` matches exact text, so target the query span rather than the entire row.
- `Purge Record` opens a confirmation; `Purge` deletes the run. `EXPORT ALL` downloads the ZIP.
- Source filters appear only when a run contains jobs from multiple boards.
- Downloads use the browser's download directory. Record the browser artifact path when proving export. The launcher allows automatic downloads, so a second download from the same page, such as `EXPORT ALL` after `Download JSON`, lands there too instead of being blocked.
