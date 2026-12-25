# is-dl

LinkedIn Internship Scraper - Extract job postings from LinkedIn and export to JSON.

This is a monorepo built with [Vite+](https://viteplus.dev/). The root package is the CLI itself, with its source under `apps/api`:

- `apps/api` - Node + Playwright backend with REST API and CLI, built by `vp pack` at the root
- `apps/web` - React + Vite + Tailwind + TanStack Router frontend
- `apps/tui` - Go Bubble Tea TUI

## Installation

Needs Node.js 24+. On Linux or macOS:

```bash
curl -fsSL https://github.com/zytact/is-dl/releases/latest/download/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://github.com/zytact/is-dl/releases/latest/download/install.ps1 | iex
```

This installs the latest release into `~/.local/bin/is-dl`, along with the Chromium build it uses. On Windows it writes `is-dl.cmd` for PowerShell and cmd beside it, and `is-dl` itself is what Git Bash runs. Run it again, or run `is-dl update`, to move to a newer release. Once a day, is-dl tells you when one is out.

### From a checkout

For working on is-dl itself, install dependencies and Chromium from the root:

```bash
vp install
vp exec playwright install chromium
```

Then install the `is-dl` command globally from the checkout:

```bash
vp pack && vp install -g .
```

## Releases

Merging to `main` keeps a release PR open that bumps the version and writes `CHANGELOG.md` from the `feat`, `fix` and `perf` PR titles merged since the last release. Merging that PR tags the release and attaches the package, `install.sh`, `install.ps1` and `SHA256SUMS` to it.

## Development

Start API + web:

```bash
vp run dev
```

Start specific app:

```bash
vp run dev:api   # Backend only (port 3000)
vp run dev:web   # Frontend only (port 5173)
```

Start the TUI explicitly:

```bash
vp run dev:tui   # Starts API quietly, then runs TUI
```

In TUI mode, API output is written to `apps/api/out/api.log` so the TUI owns the terminal.

## Web Interface

Open `http://localhost:5173` after starting the apps.

**Features:**

- **Scraper Form** - Configure search with keywords, location, filters
- **Real-time Logs** - Terminal-style output via SSE
- **Results Dashboard** - View all scraped datasets in a table
- **Results Inspector** - Drill down into individual job listings
- **Export All** - Download all results as a ZIP file
- **Delete Results** - Purge individual datasets
- **Abort Control** - Stop running scrapes mid-execution

## API Endpoints

The backend runs at `http://localhost:3000`:

| Method | Endpoint                 | Description                   |
| ------ | ------------------------ | ----------------------------- |
| POST   | `/api/scrape`            | Start a scrape job            |
| POST   | `/api/abort`             | Abort active scrape           |
| GET    | `/api/logs`              | SSE stream for real-time logs |
| GET    | `/api/results`           | List all saved results        |
| GET    | `/api/results/:filename` | Get specific result file      |
| DELETE | `/api/results/:filename` | Delete a result file          |
| GET    | `/api/results/export`    | Export all results as ZIP     |

### Scrape Request Body

```json
{
  "keywords": "software engineer intern",
  "location": "United States",
  "limit": 50,
  "remoteOnly": false,
  "experienceLevel": "Internship",
  "jobType": "Full-time,Part-time",
  "postedWithin": "Past week",
  "headless": true,
  "debug": false
}
```

## CLI Usage

Run the scraper CLI:

```bash
vp run cli search --keywords "software engineer intern" --location "United States" --limit 30
```

### First Run (Authentication)

Run `is-dl login` once, at a terminal. It opens a browser window; log in to LinkedIn and press Enter. The session is stored outside the repo (`~/.local/state/is-dl/storageState.json` on Linux, `~/Library/Application Support/is-dl` on macOS, `%LOCALAPPDATA%\\is-dl\\State` on Windows) with `0600` permissions where the OS supports them.

Every other command refuses to prompt. Without a session they exit `3` immediately instead of blocking on stdin. So does a search that lands on LinkedIn's signed-out page, and `is-dl doctor` when LinkedIn's login cookie is the only thing missing. LinkedIn deletes that cookie when it revokes a session, so run `is-dl login` again then.

### Using a browser you already run

`--cdp <url|port>`, `IS_DL_CDP` or `cdp = "..."` in the config attaches LinkedIn searches to a browser that is already running with a DevTools port, such as `chrome --remote-debugging-port=9222`. The search opens a tab in that browser's signed-in profile and closes only that tab. No session file is read or written, so `is-dl login` is not needed. Pass a port for a browser on this machine, or the full `http://` or `ws://` endpoint.

### Command-Line Options

```
-k, --keywords <query>           Search keywords (required)
-l, --location <location>        Location (can be "Remote", country, or city)
--limit <number>                 Maximum number of jobs to scrape (default: 50)
--experience-level <levels>      Comma-separated experience levels
--remote-only                    Only show remote jobs
--posted-within <timeframe>      Filter by posting date
--job-type <types>               Comma-separated job types
--blocked-companies <names>      Comma-separated companies to skip, replaces the config list
-p, --profile <name>             Use a saved profile from config
-o, --out <dir|->                Output directory, or "-" for stdout
--timeout <ms>                   How long LinkedIn gets to load a page or a job (default: 30000)
--json                           JSON on stdout, no stderr logs unless --verbose
--verbose                        Debug-level logs on stderr
--debug                          Enable debug mode
--no-headless                    Show browser window
--cdp <url|port>                 Run LinkedIn in this already running browser
-h, --help                       Show help message
```

### Examples

**Search for remote internships:**

```bash
vp run cli search -k "data science" -l "Remote" --remote-only --posted-within "Past week"
```

**Search for frontend developer positions with browser visible:**

```bash
vp run cli search -k "frontend developer" -l "San Francisco" --experience-level "Internship" --no-headless
```

## Output

Runs are written to the user data directory (`~/.local/share/is-dl/runs` on Linux) as `<runId>.json`, alongside an `index.json` listing. Use `is-dl runs list`, `is-dl runs show latest`, or `--out <dir>` to write somewhere explicit.

Each job includes `aiAgentSignals` for rules-based detection of AI coding-agent/tool mentions. `meta.aiAgentSummary` includes detected/high/medium/low counts for quick LLM review.

### Data Extracted Per Job

```typescript
interface JobListing {
  jobId: string | null;
  jobUrl: string;
  title: string | null;
  companyName: string | null;
  companyUrl: string | null;
  locationText: string | null;
  postedAtText: string | null; // "3 days ago"
  postedAtIso: string | null; // ISO timestamp
  jobType: string | null;
  alumniCount: string | null; // "X alumni work here"
  descriptionText: string | null;
  requirementsText: string | null;
  aiAgentSignals: AiAgentSignals;
}
```

## Scripts

From the root:

```bash
vp run dev       # Start API + web in dev mode
vp run dev:tui   # Start API + TUI, with API logs redirected
vp run build     # Build all apps
vp check         # Format, lint, typecheck
vp test run      # Run tests
```

## Project Structure

```
is-dl/
├── apps/
│   ├── api/                      # Node + Playwright backend
│   │   ├── src/
│   │   │   ├── server.ts         # REST API server
│   │   │   ├── cli.ts            # CLI entry point
│   │   │   ├── scraper.ts        # Main scraper logic
│   │   │   ├── types.ts          # TypeScript interfaces
│   │   │   ├── output.ts         # Output formatting
│   │   │   ├── normalize.ts      # Data normalization
│   │   │   └── linkedin/         # LinkedIn-specific modules
│   │   │       ├── browser.ts    # Browser setup & auth
│   │   │       ├── search.ts     # Search page scraping
│   │   │       ├── job.ts        # Job detail extraction
│   │   │       └── search-url.ts # URL builder
│   │   └── out/                  # Scraped output
│   └── web/                      # React + Vite frontend
│       ├── src/
│       │   ├── routes/
│       │   │   ├── index.tsx     # Scraper form + logs
│       │   │   └── results.tsx   # Results dashboard
│       │   ├── components/
│       │   │   ├── ScraperForm.tsx
│       │   │   ├── TerminalLogs.tsx
│       │   │   ├── ResultsDashboard.tsx
│       │   │   └── ResultsInspector.tsx
│       │   ├── router.tsx
│       │   └── main.tsx
│       └── package.json
├── vite.config.ts     # Vite+ pack, lint, format, test and staged config
├── pnpm-workspace.yaml
├── tsconfig.json      # Shared TypeScript base config
└── package.json       # The is-dl package itself: bin, deps, scripts
```

## Tech Stack

**Backend:**

- [Node.js](https://nodejs.org) - Runtime & HTTP server
- [Playwright](https://playwright.dev) - Browser automation
- [Archiver](https://www.archiverjs.com) - ZIP export

**Frontend:**

- [React 19](https://react.dev) - UI framework
- [Vite](https://vite.dev) - Build tool
- [Tailwind CSS 4](https://tailwindcss.com) - Styling
- [TanStack Router](https://tanstack.com/router) - Routing
- [Motion](https://motion.dev) - Animations
- [Lucide](https://lucide.dev) - Icons

## Goal

Going through LinkedIn is a mess. It is filled with trash posts and wastes time. The goal of this project is to find internships on LinkedIn based on search keywords. Then the task is to get all the data, namely, position title, how long ago it was posted, location, description, requirements, company, job type etc in a JSON which you can preferably feed to an AI.

## Notes

- Session state is saved outside the repo, at the paths listed under First Run (Authentication)
- Rate limiting is built-in (1-3 second delay between job extractions)
- The scraper uses Playwright with Chromium for reliable extraction
- Location can be flexible: "Remote", "United States", "San Francisco, CA", etc.
- LinkedIn reads location, remote, experience level and job type from the query text, so is-dl appends them to your keywords, for example `software engineer, internship, remote, in India`. LinkedIn interprets that text itself, and a search with no location uses the account's last searched location.
- `--source ycombinator` reads the Y Combinator job board over plain HTTP with no login. `--ycombinator-roles` picks the role pages, each about 35 listings, and keywords are not matched there. The filters read fields the listing publishes: `--job-type`, `--remote-only`, `--location`, `--ycombinator-max-experience` and `--ycombinator-skip-us-only`. Each job carries `applyUrl`, which needs a signed-in Y Combinator account.
- `--source wellfound` reads Wellfound role pages over plain HTTP with no login. `--wellfound-roles` picks the role pages and `--location` picks the place, written as Wellfound's slug such as `india` or `bangalore`. An unknown role or place fails rather than searching a broader page. A search reads at most 3 pages of about 35 listings per role, plus each returned job's own page for its description, and keywords are not matched. The filters read fields the listing publishes: `--job-type`, `--remote-only` and `--wellfound-max-experience`.
- CORS is enabled for all API endpoints

Built with [Vite+](https://viteplus.dev/) and [pnpm](https://pnpm.io/).
