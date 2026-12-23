#!/usr/bin/env bash
# Runs groups of the scroll comparison: released and change alternate in rounds, one dev server at a time.
# usage: run.sh <change checkout> <released checkout> <group>...
# A group: click-firefox | slow-<engine>-<size>-<RO|CPU|BUSY>-<B|B2>-<20|120>-<part>
# Exit 6: a wrong run of the change. A group that is not valid is run once more and never counted.
set -u
CHANGE=$1; RELEASED=$2; shift 2
cd "$(dirname "$0")" || exit 1
OUT=$(mktemp -d)
SERVER=""; SAMPLER=""
down() { [ -n "$SERVER" ] && kill -- -"$SERVER" 2>/dev/null; SERVER=""; for _ in $(seq 40); do curl -s -o /dev/null http://127.0.0.1:5241/ || return 0; sleep 0.5; done; echo "the server did not stop"; exit 3; }
trap '[ -n "$SAMPLER" ] && kill $SAMPLER 2>/dev/null; down' EXIT
free() { awk '/MemAvailable/ { printf "%.1f\n", $2 / 1048576 }' /proc/meminfo; }
up() { # side engine
  local dir=$CHANGE want=1 i got; [ "$1" = released ] && { dir=$RELEASED; want=0; }
  setsid bash -c "cd '$dir' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5241 --strictPort" > "$OUT/dev.log" 2>&1 &
  SERVER=$!
  for i in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=shell-chat&theme=light" && break; sleep 1; done
  # the page really comes from the side asked for: only the change has list-hold's "stale"
  got=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts | grep -c 'stale(' )
  [ "$([ "$got" -gt 0 ] && echo 1 || echo 0)" = $want ] || { echo "  WRONG BUILD served for $1 (marker $got)"; return 1; }
  # one run to warm the server up; not counted
  for i in 1 2 3; do PORT=5241 BUILD=warm LIST=1 timeout 120 node del.mjs B 1 "$2" > "$OUT/warm.txt" 2>&1; grep -q '^  run ' "$OUT/warm.txt" && ! grep -q '^  ERROR' "$OUT/warm.txt" && return 0; done
  echo "  warm-up failed:"; grep -E 'ERROR|Error' "$OUT/warm.txt" | head -3 | cut -c1-200; return 1
}
group() { # name; prints its RESULT line. 0 good, 1 not valid, 6 a wrong run of the change
  local n=$1 e z w c d part set="NONE=0" runs size x r f low bad ok=1
  if [ "$n" = click-firefox ]; then e=firefox; size=900x700; c=F; runs=10; set="FDELAY=50"; d=50
  else
    IFS=- read -r _ e size w c d part <<< "$n"
    case $w in RO) set="RO=50" ;; CPU) set="CPU=4" ;; BUSY) set="BUSY=30" ;; *) echo "unknown group $n"; exit 1 ;; esac
    if [ "$d" = 20 ]; then d=20,60; runs=10; else d=120,220,400; runs=6; fi
  fi
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  for r in 1 2; do for x in released change; do
    f=$OUT/r-$x-$r.txt
    if up $x $e; then env $set DELAYS=$d LIST=1 ALLLOG=1 PORT=5241 BUILD=$x PAR=2 SIZE=$size timeout 240 node del.mjs $c $runs $e > "$f" 2>&1; else echo "no server" > "$f"; fi
    down
    [ "$(grep -c '^  run ' "$f")" = $runs ] && ! grep -qE '^  ERROR|CRASH' "$f" || { ok=0; echo "  $x round $r not complete"; grep -E '^  ERROR|CRASH' "$f" | head -3 | cut -c1-200; }
    echo "  $(node round.cjs "$f")"
  done; done
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1)
  awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  bad() { cat "$OUT"/r-$1-*.txt | grep -c '^  done BAD'; }
  cat "$OUT"/r-*.txt | grep '^  done BAD' | cut -c1-200
  echo "RESULT $n: released $(bad released)/$((2 * runs)) bad, change $(bad change)/$((2 * runs)) bad, lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  [ "$(bad change)" = 0 ] || return 6
  [ $ok = 1 ]
}
for n in "$@"; do
  echo "GROUP $n $(date -u +%T)"
  group "$n"; rc=$?
  [ $rc = 1 ] && { echo "again: $n"; group "$n"; rc=$?; }
  [ $rc = 6 ] && { echo "STOP: a wrong run of the change in $n"; exit 6; }
done
echo "DONE $(date -u +%T)"
