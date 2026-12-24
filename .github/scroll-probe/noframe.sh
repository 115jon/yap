#!/usr/bin/env bash
# A jump asked with no frame drawn since rows changed, on main alone.
# usage: noframe.sh <change checkout> <released checkout> <group>...   (only the released checkout is served)
# group: noframe-<chromium|firefox>[-forced][:<case>,<case>...]
#   Without cases: down, up, older-down, older-up, again-up and hidden; -forced: down, up, older-down, older-up.
#   -forced runs the list's frames and its 200 ms fallback at once, which the app does not do: it says what the
#   browser does in that state, not that the app gets there.
# Prints a TRY line per try (5 a case, each with its control), then a SUMMARY line per case (noframe-judge.cjs).
# Exits 1 where a case is short of tries.
set -u
RELEASED=$2; shift 2
cd "$(dirname "$0")" || exit 1
OUT=$(mktemp -d)
SERVER=
down() {
  [ -n "$SERVER" ] && kill -- -"$SERVER" 2>/dev/null; SERVER=
  for _ in $(seq 40); do curl -s -o /dev/null --max-time 2 http://127.0.0.1:5241/ || return 0; sleep 0.5; done
  echo "the server did not stop"; exit 3
}
trap down EXIT
up() {
  setsid bash -c "cd '$RELEASED' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5241 --strictPort" > "$OUT/dev.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=shell-chat&theme=light" && break; sleep 1; done
  # main has no `keepRow(`
  got=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts)
  [ -n "$got" ] && ! grep -q 'keepRow(' <<< "$got" || { echo "no server, or the wrong build"; return 1; }
}
rc=0
up || exit 1
# one short run to warm the server up; not counted
PORT=5241 BUILD=warm SIZE=900x700 CASES=up timeout 180 node list-returns.mjs noframe 1 chromium > /dev/null 2>&1 || true
for group in "$@"; do
  echo "GROUP $group $(date -u +%T)"
  rest=${group#noframe-}
  cases=
  case $rest in *:*) cases=${rest#*:}; rest=${rest%%:*} ;; esac
  forced=0
  case $rest in *-forced) forced=1; rest=${rest%-forced} ;; esac
  case $rest in
    chromium|firefox) engine=$rest ;;
    *) echo "unknown group $group"; exit 1 ;;
  esac
  if [ -z "$cases" ]; then
    cases=down,up,older-down,older-up,again-up,hidden
    [ $forced = 1 ] && cases=down,up,older-down,older-up
  fi
  env PORT=5241 BUILD=main SIZE=900x700 CASES="$cases" FORCED=$forced \
    timeout 540 node list-returns.mjs noframe 5 $engine > "$OUT/raw.txt" 2>&1
  echo "run: exit $?"
  grep -E '^(TRY|HIDDEN) ' "$OUT/raw.txt" | cut -c1-400
  grep -m3 'Error' "$OUT/raw.txt" | grep -v '^TRY' | cut -c1-200
  node noframe-judge.cjs "$OUT/raw.txt" $engine "$cases" 5 || rc=1
done
echo "DONE $(date -u +%T)"
exit $rc
