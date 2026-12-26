# TUI

The Go terminal interface for search configuration, live logs, saved runs, job inspection, ZIP export, and deletion.

## Sub-features

- Navigate SCRAPE, LOGS, and RESULTS with Tab, Shift+Tab, or keys 1 through 3 outside a text field.
- Edit search inputs, source checkboxes, Unstop opportunity and roles, Y Combinator roles and experience ceiling, Wellfound roles and experience ceiling, and toggles.
- Start and abort a scrape.
- Follow the SSE status and log stream.
- Refresh, inspect, filter, export, and delete saved results.
- Open a full job detail and move between jobs.

## How to get to it (user POV)

Launch the verification session, then run `scripts/tui.sh start`. It starts the built `is-dl-tui` binary in a 120 by 40 tmux pane against the isolated API.

## Driving it with tmux

```bash
T=.agents/skills/verify-is-dl/scripts/tui.sh

$T start
$T capture "$EV/tui-scrape-before.txt"
$T key BTab
$T capture "$EV/tui-results.txt"
$T key Enter
$T capture "$EV/tui-run-detail.txt"
$T key Enter
$T capture "$EV/tui-job-detail.txt"
$T send l
$T capture "$EV/tui-job-detail-next.txt"
$T key b
$T capture "$EV/tui-run-detail-after-back.txt"
$T key b
$T stop
```

For a TUI-originated Unstop search, start on SCRAPE, send the keywords, use Down through the fields to Sources, toggle LinkedIn off with Space, move Down twice to `ycombinator` and once more to `wellfound`, toggling each off, continue with Down to `[ START SCAN ]`, and press Enter. For a Y Combinator search, toggle `linkedin` and `unstop` off instead, and set Limit to 4 first: focus it, send `BSpace` twice, then send `4`. For a Wellfound search, send `India` in Location, toggle `linkedin`, `unstop` and `ycombinator` off, then Down into `Wellfound Roles`, ten more Downs to `Wellfound Max Experience`, and Right twice for `1`. Tab changes screens rather than moving between form fields. Capture the form before submission, active LOGS, completed LOGS, and RESULTS.

The API replays its whole log to every new stream, so a reconnect has to replace the console, not add to it. To force one, put `scripts/relay.mjs` between the TUI and the API and restart the relay. It prints the port it listens on. After at least one search has logged:

```bash
R=.agents/skills/verify-is-dl/scripts/relay.mjs
node "$R" "$IS_DL_VERIFY_API_PORT" >"$EV/relay.port" & relay=$!
until [ -s "$EV/relay.port" ]; do sleep 0.1; done
RP=$(cat "$EV/relay.port")
$T start "http://127.0.0.1:$RP"
$T key Tab
sleep 1
$T capture "$EV/tui-logs-before-reconnect.txt"
kill "$relay"; wait "$relay"
node "$R" "$IS_DL_VERIFY_API_PORT" "$RP" >/dev/null & relay=$!
sleep 5
$T capture "$EV/tui-logs-after-reconnect.txt"
$T stop
kill "$relay"; wait "$relay"
```

### Proof

The first capture shows the SCRAPE form. RESULTS displays a run also returned by `/api/results`. Enter opens its jobs, and the next Enter shows job detail with source, pay, URL, and position metadata, and `Apply URL` on a Y Combinator job. `l` moves the detail to the next job, and `b` returns to the run with that job selected and described, so `tui-run-detail-after-back.txt` shows the `Job URL` from `tui-job-detail-next.txt`. A TUI-originated search also shows its keywords in LOGS and writes the run file. After the relay restart, `SCRAPE FINISHED` appears as many times as before it, once per search the API holds.

## Launching with `vp run start:tui`

`vp run start:tui` and `vp run dev:tui` run `scripts/start-api-tui.sh`, the way a developer opens the TUI. It is the one path that uses port 3000 instead of the session's ports. It reuses an API that answers `/api/results` within 10 seconds. Otherwise it looks at whatever listens on port 3000. It kills a listener whose command line is exactly `is-dl serve`, which the serve command sets as its process title, then starts its own API and the TUI: the built binary for `start:tui`, `go run` for `dev:tui`. Any other listener makes it exit 1, naming that PID and command line, and leaves it running. Quitting the TUI stops the API the script started.

It needs port 3000 free, and a session launched first so `apps/tui/bin/is-dl-tui` exists. The recipe runs in a subshell with `set -euo pipefail`, so a failed check stops it and its `EXIT` trap stops every process it started without touching the caller's shell. It signals only those processes. It pins `PATH` to the session's Node the way `drive.sh` does, and passes `PATH` and the `XDG_*` roots into tmux, because a tmux server that is already running ignores the caller's environment:

```bash
. ./.local/verify-is-dl/session.env
(
  set -euo pipefail
  export PATH="$IS_DL_VERIFY_NODE_DIR:$PATH"
  [ -z "$(lsof -t -iTCP:3000 -sTCP:LISTEN)" ] || { echo "Free port 3000 first." >&2; false; }
  pane_env=(-e "PATH=$PATH" -e "XDG_CONFIG_HOME=$XDG_CONFIG_HOME" -e "XDG_DATA_HOME=$XDG_DATA_HOME"
    -e "XDG_STATE_HOME=$XDG_STATE_HOME" -e "XDG_CACHE_HOME=$XDG_CACHE_HOME")
  other= tsx= stale=
  trap '{ kill $other; kill -9 $stale; kill $tsx; tmux kill-session -t start-tui; } 2>/dev/null || true' EXIT

  python3 -m http.server 3000 --bind 127.0.0.1 & other=$!
  sleep 1
  status=0
  vp run start:tui >"$EV/start-tui-foreign.txt" 2>&1 || status=$?
  echo "exit $status" >>"$EV/start-tui-foreign.txt"
  curl -sS -o /dev/null -w 'python server: %{http_code}\n' localhost:3000/ >>"$EV/start-tui-foreign.txt"
  kill "$other"; wait "$other" 2>/dev/null || true
  other=

  IS_DL_SERVE_PORT=3000 node_modules/.bin/tsx apps/api/src/cli.ts serve >/dev/null 2>&1 & tsx=$!
  for _ in {1..60}; do
    stale=$(pgrep -P "$tsx") && lsof -a -p "$stale" -iTCP:3000 -sTCP:LISTEN >/dev/null && break
    stale=
    sleep 0.5
  done
  [ -n "$stale" ] || { echo "The tsx server never listened on port 3000." >&2; false; }
  echo "stale PID $stale" >"$EV/start-tui-stale.txt"
  kill -STOP "$stale"
  tmux new-session -d -s start-tui -x 120 -y 40 "${pane_env[@]}" "vp run start:tui"
  for _ in {1..60}; do
    tmux capture-pane -p -t start-tui | grep -q '1: SCRAPE' && break
    sleep 0.5
  done
  tmux capture-pane -p -t start-tui >>"$EV/start-tui-stale.txt"
  ps -o pid=,args= -p "$(lsof -t -iTCP:3000 -sTCP:LISTEN)" >>"$EV/start-tui-stale.txt"
  tmux send-keys -t start-tui C-c
  sleep 3
  lsof -iTCP:3000 -sTCP:LISTEN >>"$EV/start-tui-stale.txt" || echo "port 3000 free" >>"$EV/start-tui-stale.txt"
)
```

### Proof

`start-tui-foreign.txt` shows `Port 3000 is taken by PID <pid>, which is not is-dl serve: python3 -m http.server ...`, `exit 1`, and `python server: 200`. `start-tui-stale.txt` starts with `stale PID <pid>`, then shows the SCRAPE tab, an `is-dl serve` listener with a different PID, and `port 3000 free` after Ctrl+C.

## Gotchas

- `tui.sh send` types literal text. `tui.sh key` sends one tmux key such as `Tab`, `BTab`, `Space`, or `Enter`.
- The TUI redraws after the key is handled, so a `capture` taken straight after `key` or `send` can still show the previous screen. Wait about a second before a capture that has to show the new one.
- The TUI talks to `--api`, else `IS_DL_API_URL`, else `http://localhost:3000`. `tui.sh` passes the session's API.
- Keys `1`, `2` and `3` switch screens and `q` quits, except while Keywords, Location or Limit has focus, where they are typed. Keywords has focus at start, so use `Tab` and `BTab` to change screens from there. An emptied Limit field means 50.
- Starting a search moves to LOGS automatically. A search started through the API does not, so press `Tab` on SCRAPE.
- The TUI retries a dropped log stream every 2 seconds.
- All four sources start selected. `Wellfound Roles` and `Wellfound Max Experience` exist only while `wellfound` is checked, and a search with no Wellfound role checked shows `select at least one Wellfound role`. `YC Roles`, `YC Max Experience` and the `YC Skip US-only` toggle exist only while `ycombinator` is checked, and a search with no YC role checked shows `select at least one Y Combinator role`.
- The form is taller than the 40-row pane and scrolls with the focused field, so capture after moving focus to the field you want in the proof.
- Export writes `results-export.zip` to `$IS_DL_VERIFY_DIR/tui-work/` because that is the TUI working directory.
- An export, delete or load started on RESULTS finishes whichever screen is open. RESULTS keeps an export or error message until the next key pressed there.
- The TUI asks the terminal for clicks and the wheel only, never bare pointer motion, so moving the mouse costs no redraw.
- Opened runs are cached in a 16-entry LRU, evicted on delete and pruned on list refresh.
- Ctrl+C exits the whole app from any screen and field. Use `b` or `Escape` to leave detail views.
