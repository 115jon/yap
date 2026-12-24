#!/usr/bin/env bash
# The held older page beside main, headed on a virtual screen: older.mjs, one dev server at a time.
# usage: older.sh <change checkout> <released checkout> row-<engine>-older-<blocked|plain>...
# Prints RESULT per group.
set -u
CHANGE=$1; RELEASED=$2; shift 2
cd "$(dirname "$0")" || exit 1
OUT=$(mktemp -d)
sudo apt-get install -y xvfb > "$OUT/apt.log" 2>&1 || { tail -5 "$OUT/apt.log"; exit 1; }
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
  n=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts | grep -c 'onJumpEnded')
  if [ "$2" = change ]; then [ "$n" -gt 0 ]; else [ "$n" -eq 0 ]; fi || { echo "no server, or the wrong build for $2"; exit 1; }
  # not counted: the first page loads slowly
  RUNS=1 screen timeout 300 node older.mjs chromium plain > "$OUT/warm-$2.log" 2>&1
}
rc=0
for side in released change; do
  if [ "$side" = change ]; then serve "$CHANGE" change; else serve "$RELEASED" released; fi
  for g in "$@"; do
    echo "GROUP $side $g $(date -u +%T)"
    case $g in
      row-*-older-blocked) into=blocked ;; row-*-older-plain) into=plain ;;
      *) echo "bad group $g"; rc=1; continue ;;
    esac
    engine=${g#row-}; engine=${engine%%-*}
    SIDE=$side RUNS=${RUNS:-12} screen timeout 700 node older.mjs "$engine" "$into" > "$OUT/r.txt" 2>&1 || { echo "FAILED $side $g"; rc=1; }
    cat "$OUT/r.txt"
    grep -E '^CELL ' "$OUT/r.txt" >> "$OUT/$side.all" || rc=1
  done
done
echo "=== beside each other"
grep -h '^CELL ' "$OUT"/released.all "$OUT"/change.all | sed 's/^/RESULT /' | sort -k4
echo "DONE $(date -u +%T)"
exit $rc
