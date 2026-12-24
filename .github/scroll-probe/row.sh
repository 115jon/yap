#!/usr/bin/env bash
# The wheel change beside main, headed on a virtual screen: row.mjs, one dev server at a time.
# usage: row.sh <change checkout> <released checkout> row-<engine>-<into>-<input>[+<input>...]...
# Prints RESULT per group. Exits 3 if Playwright's wheel loses a turn in Firefox on the change.
set -u
CHANGE=$1; RELEASED=$2; shift 2
cd "$(dirname "$0")" || exit 1
OUT=$(mktemp -d)
sudo apt-get install -y xvfb xdotool > "$OUT/apt.log" 2>&1 || { tail -5 "$OUT/apt.log"; exit 1; }
screen() { xvfb-run -a -s "-screen 0 1280x1024x24" "$@"; }
SERVER=
stop() { [ -n "$SERVER" ] && kill -- -"$SERVER" 2>/dev/null; SERVER=; }
trap stop EXIT
# serve <checkout> <released|change>: the marker tells which build answers.
serve() {
  stop
  for _ in $(seq 30); do curl -s -o /dev/null --max-time 2 http://127.0.0.1:5241/ || break; sleep 1; done
  setsid bash -c "cd '$1' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port 5241 --strictPort" > "$OUT/dev-$2.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=shell-chat&theme=light" && break; sleep 1; done
  local n
  n=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts | grep -c 'meant(')
  if [ "$2" = change ]; then [ "$n" -gt 0 ]; else [ "$n" -eq 0 ]; fi || { echo "no server, or the wrong build for $2"; exit 1; }
  # not counted: the first page loads slowly
  RUNS=0 screen timeout 120 node row.mjs chromium jump click > /dev/null 2>&1
}
rc=0
for side in released change; do
  if [ "$side" = change ]; then serve "$CHANGE" change; else serve "$RELEASED" released; fi
  for g in "$@"; do
    echo "GROUP $side $g $(date -u +%T)"
    rest=${g#row-}; engine=${rest%%-*}; rest=${rest#*-}
    # <into> and an input both have dashes of their own, so <into> is matched by name.
    case $rest in
      jump-*) into=jump ;; newest-*) into=newest ;; seq-*) into=seq ;;
      measure-end-*) into=measure-end ;; measure-top-*) into=measure-top ;;
      *) echo "bad group $g"; rc=1; continue ;;
    esac
    inputs=${rest#"$into"-}
    SIDE=$side screen timeout 1500 node row.mjs "$engine" "$into" "${inputs//+/,}" > "$OUT/r.txt" 2>&1 || { echo "FAILED $side $g"; rc=1; }
    cat "$OUT/r.txt"
    grep '^LOSTBY ' "$OUT/r.txt" >> "$OUT/$side.lost"
    grep -E '^(CELL|SEQ) ' "$OUT/r.txt" >> "$OUT/$side.all" || rc=1
  done
done
echo "=== beside each other"
grep -h '^CELL ' "$OUT"/released.all "$OUT"/change.all | sed 's/^/RESULT /' | sort -k4
# Every lost turn by the write that was there.
for side in released change; do grep -h '^LOSTBY ' "$OUT"/$side.lost 2>/dev/null; done | sort | uniq -c | sed 's/^ */RESULT /'
# At rest: the same positions to the pixel, or the line that differs.
diff <(grep '^SEQ ' "$OUT/released.all" | sed 's/^SEQ released /SEQ /') <(grep '^SEQ ' "$OUT/change.all" | sed 's/^SEQ change /SEQ /') \
  && echo "RESULT SEQ same on both" || { echo "RESULT SEQ differs"; rc=1; }
if grep -E '^CELL change firefox [a-z-]+ pw-[a-z]+: .* lost [1-9]' "$OUT/change.all"; then
  echo "STOP: a pixel wheel lost the turn in Firefox"; rc=3
fi
echo "DONE $(date -u +%T)"
exit $rc
