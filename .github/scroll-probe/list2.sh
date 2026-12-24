#!/usr/bin/env bash
# The groups run.sh does not have. Released and change are served the same way as there.
# usage: list2.sh <change checkout> <released checkout> <group>...
# a-<engine>-<size>-<1|2>: list-a.mjs, cases A and B (1) or B2 and C (2), 20 runs each, the change only.
#   Bad: a run its case calls wrong, or one that ended in an error that is no crash.
#   With part 1 at 900x700 come 5 runs of case B on the released build, shown only: the judge can say bad.
# F-<engine>: del.mjs, case F (a delete, the click 50 ms later), 20 runs a build.
#   Bad: any bad run or error of the change. With no bad run of released the group proves nothing.
# returns: list-returns.mjs, leaving and coming back, 12 lines a build. Bad line of the change: see JUDGE below.
# What a judge cannot decide is bad. A group is not valid only for the machine: under 8 GiB free, no server, wrong
# build. That one is run once more and never counted. A browser crash is neither good nor bad: the group is run once
# more, and a second crash stops the job.
# Exit 6: the change is bad by those rules. Exit 7: a second crash.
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
  # the page really comes from the side asked for: only the change has list-hold's "askAgain"
  got=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/list-hold.ts | grep -c 'askAgain(' )
  [ "$([ "$got" -gt 0 ] && echo 1 || echo 0)" = $want ] || { echo "  WRONG BUILD served for $1 (marker $got)"; return 1; }
  # one run to warm the server up; not counted
  for i in 1 2 3; do PORT=5241 BUILD=warm LIST=1 timeout 120 node del.mjs B 1 "$2" > "$OUT/warm.txt" 2>&1; grep -q '^  run ' "$OUT/warm.txt" && ! grep -q '^  ERROR' "$OUT/warm.txt" && return 0; done
  echo "  warm-up failed:"; grep -E 'ERROR|Error' "$OUT/warm.txt" | head -3 | cut -c1-200; return 1
}
# the lowest free memory of a group counts: under 8 GiB it is not valid
sample() { free > "$OUT/mem"; (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!; }
crashes() { cat "$@" 2>/dev/null | grep -cE '^(  ERROR|POINT|Error).*\[CRASH'; }
# after a group: bad 1 or 0; needs CR (crashes) and ok. 6 bad, 5 a crash, 1 not valid, 0 counted
verdict() { [ $1 = 0 ] || return 6; [ $CR = 0 ] || return 5; [ $ok = 1 ]; }
unsample() { kill $SAMPLER 2>/dev/null; SAMPLER=""; low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0; }
valid() { [ $ok = 1 ] && echo valid || echo "NOT VALID"; }
# one side on its own server: side engine file, then VAR=value... and the command
side() {
  local x=$1 e=$2 f=$3 rc; shift 3
  if up $x $e; then env PORT=5241 BUILD=$x PAR=2 "$@" > "$f" 2>&1; rc=$?; else echo "  NO SERVER" > "$f"; rc=9; fi
  down
  return $rc
}
a_group() {
  local n=$1 e size part cases rc bad lines ok=1 low wrong=0 shown="not run" f="$OUT/a.txt" g="$OUT/a-released.txt"
  IFS=- read -r _ e size part <<< "$n"
  case $part in 1) cases=A,B ;; 2) cases=B2,C ;; *) echo "unknown group $n"; exit 1 ;; esac
  rm -f "$f" "$g"
  sample
  side change $e "$f" SIZE=$size STOP_ON_BAD=1 DEBUG=1 LINES=60 timeout 480 node list-a.mjs $cases 20 $e; rc=$?
  if [ $size-$part = 900x700-1 ]; then
    side released $e "$g" SIZE=$size timeout 180 node list-a.mjs B 5 $e
    shown="$(sed -nE "s/^$e case B: ([0-9]+ of [0-9]+ bad).*/\1/p" "$g") in case B"
    [[ $shown == *"0 of 5"* || $shown == " in"* ]] && shown="$shown, THE JUDGE HAS NOT SAID BAD"
  fi
  unsample
  lines=$(grep -cE "^$e case [A-Z0-9]+: [0-9]+ of 20 bad" "$f")
  bad=$(sed -nE "s/^$e case [A-Z0-9]+: ([0-9]+) of [0-9]+ bad.*/\1/p" "$f" | awk '{ s += $1 } END { print s + 0 }')
  CR=$(crashes "$f"); [ $rc = 9 ] && ok=0
  # exit 3 of the script: a wrong run that was no crash, and no second case after it. Cases missing without that: bad too
  [ $rc = 3 ] && wrong=1
  [ $rc != 9 ] && [ $rc != 3 ] && [ "$CR" = 0 ] && { [ $rc != 0 ] || [ "$lines" != 2 ]; } && { wrong=1; echo "  UNDECIDED: exit $rc, $lines of 2 cases"; tail -3 "$f" | cut -c1-200; }
  grep -E "^$e case |^  (ERROR|STOP) " "$f" | cut -c1-300
  [ "$bad" = 0 ] || grep -vE "^$e case |^  (done|run|ERROR|STOP) " "$f" | tail -60 | cut -c1-300
  echo "RESULT $n: released $shown, change $bad bad of 40 ($lines of 2 cases reported), crashes $CR, lowest free $low GiB, $(valid)"
  verdict $wrong
}
f_group() {
  local n=$1 e x order ok=1 low cb rb wrong=0
  e=${n#F-}
  order="released change"; [ $e = firefox ] && order="change released"
  rm -f "$OUT"/F-*
  sample
  for x in $order; do
    side $x $e "$OUT/F-$x.txt" SIZE=900x700 FDELAY=50 LIST=1 ALLLOG=1 timeout 240 node del.mjs F 20 $e
    grep -q '^  NO SERVER' "$OUT/F-$x.txt" && { ok=0; continue; }
    [ "$(grep -c '^  done ' "$OUT/F-$x.txt")" = 20 ] || { echo "  UNDECIDED: $x has $(grep -c '^  done ' "$OUT/F-$x.txt") of 20 runs"; tail -3 "$OUT/F-$x.txt" | cut -c1-200; wrong=1; }
  done
  unsample
  CR=$(crashes "$OUT"/F-*.txt)
  bad() { grep -E '^  done (BAD|ERR)' "$OUT/F-$1.txt" | grep -vc '\[CRASH'; }
  cb=$(bad change); rb=$(bad released)
  [ "$cb" = 0 ] || wrong=1
  grep -hE '^  done (BAD|ERR)' "$OUT/F-change.txt" | cut -c1-200
  echo "RESULT $n: released $rb/20 bad, change $cb/20 bad, crashes $CR, lowest free $low GiB, $(valid)$([ $ok = 1 ] && [ "$rb" = 0 ] && echo ", PROVES NOTHING")"
  [ "$cb" = 0 ] || BADONLY=1 node logs.cjs "$OUT/F-change.txt" | awk '/^LOG /{ n++ } n <= 2'
  verdict $wrong
}
# A line is bad: the saved place is not kept, or the row moved over 1 px after it was shown. In the case "end" the row
# also moves in the released build: there it may move as far as that, in the same direction, and 1 px more. For that the
# five times of released must agree within 1 px; if not, the end line is void. An older or end line that asked for
# nothing, an error that is no crash, and a line that is missing or cannot be read are bad too.
JUDGE='
const [file, side, other] = process.argv.slice(1);
const lines = (f, s) => require("fs").readFileSync(f, "utf8").split(/\r?\n/).filter((x) => x.startsWith("POINT " + s + " ") && / returns /.test(x));
const moves = (x) => {
  const list = (k) => (x.match(new RegExp(" " + k + " (\\S+)"))?.[1] ?? "").split(",").map((v) => (v === "" ? NaN : Number(v)));
  const y = list("y"), b = list("before");
  return y.length === b.length ? y.map((v, i) => Math.round((v - b[i]) * 100) / 100) : [NaN];
};
const browser = (x) => x.split(" ")[2];
const l = lines(file, side);
const far = {};
for (const x of lines(other, "released")) if (/returns end:/.test(x)) far[browser(x)] = moves(x);
let voids = 0;
const say = [];
const bad = l.filter((x) => {
  if (/\[CRASH/.test(x)) return false;
  const m = x.match(/returns (\S+): .*kept (\w+) moved (-?[\d.]+)/);
  if (!m || /error /.test(x) || (/returns (older|end)(-self)?:/.test(x) && /asked 0( |$)/.test(x))) return true;
  const mine = moves(x);
  if (m[2] !== "true" || mine.some((v) => !Number.isFinite(v))) return true;
  if (m[1] !== "end") return mine.some((v) => Math.abs(v) > 1);
  const theirs = far[browser(x)] ?? [NaN];
  say.push("  end " + browser(x) + ": " + side + " moved " + mine.join(",") + ", released " + theirs.join(","));
  if (theirs.some((v) => !Number.isFinite(v)) || Math.max(...theirs) - Math.min(...theirs) > 1) {
    voids++;
    say.push("  VOID end " + browser(x) + ": nothing to compare with");
    return false;
  }
  const to = theirs[0];
  return mine.some((v) => Math.abs(v) > 1 && (Math.sign(v) !== Math.sign(to) || Math.abs(v) > Math.abs(to) + 1));
});
console.log(bad.length + " " + l.length + " " + voids);
for (const x of bad) console.log("  BAD " + x.slice(0, 260));
for (const x of say) console.log(x);
'
returns_of() { # side
  local x=$1 f="$OUT/R-$1.txt"
  : > "$f"
  if up $x chromium; then
    local vars="PORT=5241 BUILD=$x SIZE=900x700 ONLY=returns DROP= POINTS=1 COUNTS=1"
    env $vars RETURNS=older,cached,end,older-self,cached-self timeout 420 node list-returns.mjs points 1 chromium,firefox 2>&1 | grep -E "^POINT|Error" >> "$f"
    # and at another scale, where stored places are fractions
    env $vars DSF=1.25 RETURNS=older,cached timeout 200 node list-returns.mjs points 1 firefox 2>&1 | grep -E "^POINT|Error" >> "$f"
  else echo "NO SERVER" >> "$f"; fi
  down
}
returns_group() {
  local n=$1 ok=1 low x cb cl cv rb rl rv wrong=0
  rm -f "$OUT"/R-*
  sample
  returns_of change; returns_of released
  unsample
  for x in change released; do
    grep -q '^NO SERVER' "$OUT/R-$x.txt" && ok=0
    node -e "$JUDGE" "$OUT/R-$x.txt" $x "$OUT/R-released.txt" > "$OUT/R-$x.judged" || echo "1 0 0" > "$OUT/R-$x.judged"
  done
  read -r cb cl cv < "$OUT/R-change.judged"; read -r rb rl rv < "$OUT/R-released.judged"
  CR=$(crashes "$OUT"/R-*.txt)
  [ "$cb" = 0 ] || wrong=1
  [ $ok = 1 ] && [ "$CR" = 0 ] && [ "$cl" != 12 ] && { wrong=1; echo "  UNDECIDED: $cl of 12 lines"; }
  for x in change released; do echo " $x:"; tail -n +2 "$OUT/R-$x.judged"; grep -h "Error" "$OUT/R-$x.txt" | grep -v '^POINT' | head -3 | cut -c1-200; done
  echo "RESULT $n: released $rb bad of $rl lines, change $cb bad of $cl lines, void $cv, crashes $CR, lowest free $low GiB, $(valid)"
  verdict $wrong
}
for n in "$@"; do
  echo "GROUP $n $(date -u +%T)"
  case $n in
    a-chromium-900x700-[12] | a-chromium-390x844-[12] | a-firefox-900x700-[12] | a-firefox-390x844-[12]) run=a_group ;;
    F-chromium | F-firefox) run=f_group ;;
    returns) run=returns_group ;;
    *) echo "unknown group $n"; exit 1 ;;
  esac
  $run "$n"; rc=$?; crashed=$rc
  [ $rc = 1 ] || [ $rc = 5 ] && { echo "again: $n"; $run "$n"; rc=$?; }
  [ $rc = 5 ] && [ $crashed = 5 ] && { echo "STOP: a second crash in $n"; exit 7; }
  [ $rc = 6 ] && { echo "STOP: a wrong run of the change in $n"; exit 6; }
done
echo "DONE $(date -u +%T)"
