#!/usr/bin/env bash
# Measures what stops a running glide and whether the reader's own turn survives it: stop.mjs, on the change only.
# usage: stop.sh <change checkout> <released checkout> stop-<engine>-<app|plain>-<input>[+<input>...]...
# It gives numbers and judges nothing. It fails only without a server or a result.
set -u
CHANGE=$1; shift 2
cd "$(dirname "$0")" || exit 1
OUT=$(mktemp -d)
setsid bash -c "cd '$CHANGE' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5241 --strictPort" > "$OUT/dev.log" 2>&1 &
SERVER=$!
trap 'kill -- -$SERVER 2>/dev/null' EXIT
for _ in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=shell-chat&theme=light" && break; sleep 1; done
[ "$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts | grep -c 'askAgain(')" -gt 0 ] || { echo "no server, or the wrong build"; exit 1; }
# not counted: the first page loads slowly
timeout 120 env RUNS=0 node stop.mjs chromium-old app w1w > /dev/null 2>&1
rc=0
for n in "$@"; do
  echo "GROUP $n $(date -u +%T)"
  rest=${n#stop-}; inputs=${rest##*-}; rest=${rest%-*}; page=${rest##*-}; engine=${rest%-*}
  timeout 1500 node stop.mjs "$engine" "$page" "${inputs//+/,}" > "$OUT/r.txt" 2>&1 || { echo "FAILED $n"; rc=1; }
  cat "$OUT/r.txt"
  grep -q '^CELL ' "$OUT/r.txt" || rc=1
done
echo "DONE $(date -u +%T)"
exit $rc
