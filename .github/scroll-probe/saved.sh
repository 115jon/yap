#!/usr/bin/env bash
# The saved row kept near the end of its page: released beside the change, one dev server at a time.
# usage: saved.sh <change checkout> <released checkout> <group>...
# group: saved-<chromium|firefox|firefox125>[:<case>,<case>...]
#   Without cases: endpic, endnew and the five controls; firefox125 is Firefox at scale 1.25, endpic only.
# Prints a VISIT line per visit and a VERDICT line per case (saved-judge.cjs).
# Exits 6 where a case is wrong (not rerun), 1 where one is void (rerun its cases once, and say so).
set -u
CHANGE=$1; RELEASED=$2; shift 2
cd "$(dirname "$0")" || exit 1
OUT=$(mktemp -d)
SERVER=
down() {
  [ -n "$SERVER" ] && kill -- -"$SERVER" 2>/dev/null; SERVER=
  for _ in $(seq 40); do curl -s -o /dev/null --max-time 2 http://127.0.0.1:5241/ || return 0; sleep 0.5; done
  echo "the server did not stop"; exit 3
}
trap down EXIT
# up <released|change> <engine>: the marker tells which build answers.
up() {
  local dir=$CHANGE want=1 got
  [ "$1" = released ] && { dir=$RELEASED; want=0; }
  setsid bash -c "cd '$dir' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5241 --strictPort" > "$OUT/dev-$1.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=shell-chat&theme=light" && break; sleep 1; done
  got=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts | grep -c 'keepRow(')
  [ "$([ "$got" -gt 0 ] && echo 1 || echo 0)" = $want ] || { echo "no server, or the wrong build for $1"; return 1; }
  # one short run to warm the server up; not counted
  PORT=5241 BUILD=warm SIZE=900x700 ONLY=returns RETURNS=older-self timeout 180 node list-returns.mjs points 1 "$2" > /dev/null 2>&1 || true
}
rc=0
for group in "$@"; do
  echo "GROUP $group $(date -u +%T)"
  rest=${group#saved-}
  case $rest in
    *:*) cases=${rest#*:}; rest=${rest%%:*} ;;
    firefox125) cases=endpic ;;
    *) cases=endpic,endnew,older,cached,end,older-self,cached-self ;;
  esac
  case $rest in
    chromium) engine=chromium; scale=1; dsf= ;;
    firefox) engine=firefox; scale=1; dsf= ;;
    firefox125) engine=firefox; scale=1.25; dsf=1.25 ;;
    *) echo "unknown group $group"; exit 1 ;;
  esac
  for side in change released; do
    : > "$OUT/$side.txt"
    if up $side $engine; then
      env PORT=5241 BUILD=$side SIZE=900x700 ONLY=returns DROP= POINTS=1 COUNTS=1 RETURNS="$cases" ${dsf:+DSF=$dsf} \
        timeout 600 node list-returns.mjs points 1 $engine > "$OUT/$side.raw" 2>&1
      echo "$side: exit $?"
      grep '^POINT ' "$OUT/$side.raw" > "$OUT/$side.txt"
      grep -m3 'Error' "$OUT/$side.raw" | grep -v '^POINT' | cut -c1-200
    fi
    down
  done
  node saved-judge.cjs "$OUT/released.txt" "$OUT/change.txt" $engine $scale "$cases"
  got=$?
  if [ $got = 6 ]; then rc=6; elif [ $got != 0 ] && [ $rc = 0 ]; then rc=1; fi
done
echo "DONE $(date -u +%T)"
exit $rc
