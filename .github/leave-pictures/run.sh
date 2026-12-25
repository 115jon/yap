#!/usr/bin/env bash
# usage: run.sh <checkout with the fix> <checkout without> <out dir> [filter]
# filter: a regular expression over case names, such as 'dm-call|firefox'; empty runs every case.
set -u
AFTER=$1; BEFORE=$2; OUT=$3
export ONLY=${4:-}
cd "$(dirname "$0")" || exit 1
SERVER=""
down() { [ -n "$SERVER" ] && kill -- -"$SERVER" 2>/dev/null; SERVER=""; for _ in $(seq 40); do curl -s -o /dev/null http://127.0.0.1:5241/ || return 0; sleep 0.5; done; echo "the server did not stop"; exit 3; }
trap down EXIT
rc=0
for side in before after; do
  dir=$BEFORE; want=0; [ $side = after ] && { dir=$AFTER; want=1; }
  setsid bash -c "cd '$dir' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5241 --strictPort" > "$side-dev.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=voice" && break; sleep 1; done
  # the page really comes from the side asked for: only the fix registers control bars
  got=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/voice/VoiceControls.tsx | grep -c 'callControlsRef')
  [ "$([ "$got" -gt 0 ] && echo 1 || echo 0)" = $want ] || { echo "WRONG BUILD served for $side"; exit 2; }
  # one load to let the server finish building its dependencies; not counted
  PORT=5241 WARM=1 node pictures.mjs $side "$OUT/warm" > /dev/null 2>&1
  PORT=5241 node pictures.mjs $side "$OUT" || rc=$?
  down
done
rm -rf "$OUT/warm"
exit $rc
