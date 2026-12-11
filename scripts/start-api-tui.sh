#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TUI_DIR="$ROOT/apps/tui"
API_LOG="$ROOT/apps/api/out/api.log"
MODE="${1:-start}"
API_PID=""
API_STARTED=0

if [[ "$MODE" != "dev" && "$MODE" != "start" ]]; then
  echo "Usage: $0 [dev|start]" >&2
  exit 2
fi

mkdir -p "$(dirname "$API_LOG")"

api_ready() {
  curl -fsS --max-time 2 http://localhost:3000/api/results >/dev/null 2>&1
}

is_dl_serve() {
  [[ " $1 " =~ [/\ ](is-dl|apps/api/src/cli\.ts)\ serve\  ]]
}

stop_stale_api() {
  local pid command
  local stale=()
  for pid in $(lsof -t -iTCP:3000 -sTCP:LISTEN); do
    command="$(ps -o args= -p "$pid")" || continue
    if ! is_dl_serve "$command"; then
      echo "Port 3000 is taken by PID $pid, which is not is-dl: $command" >&2
      echo "Stop that process, then run this script again." >&2
      exit 1
    fi
    stale+=("$pid")
  done
  if ((${#stale[@]})); then
    kill -9 "${stale[@]}" 2>/dev/null || true
  fi
}

start_api() {
  if api_ready; then
    return
  fi

  stop_stale_api
  : >"$API_LOG"

  setsid bash -c 'cd "$1" && exec vp run "$2:api"' bash "$ROOT" "$MODE" >>"$API_LOG" 2>&1 &

  API_PID="$!"
  API_STARTED=1

  for _ in {1..60}; do
    if api_ready; then
      return
    fi
    if ! kill -0 "$API_PID" 2>/dev/null; then
      echo "API failed to start. See $API_LOG" >&2
      exit 1
    fi
    sleep 0.5
  done

  echo "API did not become ready. See $API_LOG" >&2
  exit 1
}

cleanup() {
  if [[ "$API_STARTED" == "1" && -n "$API_PID" ]]; then
    kill -TERM "-$API_PID" 2>/dev/null || kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}

trap cleanup EXIT INT TERM

start_api

if [[ "$MODE" == "dev" ]]; then
  TUI_CMD=(go run ./...)
elif [[ -f "$TUI_DIR/bin/is-dl-tui" ]]; then
  TUI_CMD=(./bin/is-dl-tui)
else
  echo "TUI binary not found. Run 'vp run --filter @repo/tui build' or use 'vp run dev:tui'." >&2
  exit 1
fi

cd "$TUI_DIR"
"${TUI_CMD[@]}"
