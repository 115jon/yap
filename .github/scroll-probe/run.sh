#!/usr/bin/env bash
# Runs groups of the scroll comparison: released and change alternate in rounds, one dev server at a time.
# usage: run.sh <change checkout> <released checkout> <group>...
# A group: click-firefox | slow-<engine>-<size>-<RO|CPU|BUSY>-<B|B2>-<20|120>-<part>
# diag-<slow group>: one round of released, four of the change, two of them with the log of HOLDLOG. It gives a rate
# and never stops; the logs of wrong runs of the change and of two good ones of delay 400 are printed.
# halt-<part>[-swap]: what the change's halt does to a running glide, as it is and in two variants of del.mjs's HALT,
# 12 runs each, with BUSY in Firefox. The delete comes 45 to 75 ms after the smooth write: at a fixed delay after the
# click a slower machine deletes before the rows have grown, and the shorter list then stops the glide by itself.
# stall-<engine>-<older|gone>-<none|250|mid>: at the end, a delete and then a click on a far reply; after the jump's ask
# older rows load, or its target goes. 250: the main thread is blocked that long, 30 ms after the click. mid: no block,
# and the rows change 2 frames after the first smooth write instead. 12 runs a build in turn. It gives numbers and never
# stops. A VOID run (a stall whose ask was not early; mid: not mid-glide) is run again, 3 times at most.
# stall-<engine>-wheel-mid: as gone-mid, but the reader turns a real wheel notch mid-glide and the target goes in that
# frame. Bad is a script write toward the end after that, or a rest more than 200 px nearer the end than at the notch.
# stall-<engine>-<case>-try: the mid group with one run a build, to see that its set-up works.
# Every mid group also prints each run's short sequence, smooth write to 1000 ms after the rows changed (short.cjs).
# stall-<engine>-above-mid: the same, but a tall row above the view goes. Every mid run goes on with one wheel notch and a
# jump to the newest message. Their RESULT lines count a list that moved more than 40 px off the notch, rows with a hole
# or an overlap before or after it, and a jump that ended short of the end; `bad` counts none of these.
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
  # the page really comes from the side asked for: only the change has $MARK in $MARKED
  got=$(curl -s --max-time 30 http://127.0.0.1:5241/src/components/chat/${MARKED:-list-hold.ts} | grep -c "${MARK:-fromEnd}" )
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
    if up $x $e; then env $set DELAYS=$d LIST=1 ALLLOG=1 PORT=5241 BUILD=$x PAR=2 SIZE=$size $([ $x = change ] && echo HOLDLOG=1) timeout 240 node del.mjs $c $runs $e > "$f" 2>&1; else echo "no server" > "$f"; fi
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
  for x in released change; do node first.cjs $x "$OUT"/r-$x-*.txt; done
  # every wrong run of the change with its log, judged by that log
  BADONLY=1 node logs.cjs "$OUT"/r-change-*.txt
  node known.cjs "$OUT"/r-change-*.txt > "$OUT/judged"; cat "$OUT/judged"
  local b k; b=$(bad change); k=$(grep -c '^  KNOWN' "$OUT/judged")
  if [ "$b" != 0 ]; then
    # one fault is known, and only with slowed size reports: at most 3 of 12 or 5 of 20, and fewer than the released build.
    # More of it fail this group alone; the others go on.
    [[ $n == slow-*-RO-* ]] && [ "$b" = "$k" ] && [ "$b" -lt "$(bad released)" ] || return 6
    [ "$b" -le $([ $runs = 10 ] && echo 5 || echo 3) ] || { echo "RESULT $n: OVER THE LIMIT with $b/$((2 * runs)) of the known fault"; OVER=1; return 0; }
    echo "RESULT $n: passed with $b/$((2 * runs)) of the known fault"
  fi
  [ $ok = 1 ]
}
# one round: file side engine case runs size delays set... ; sets ok=0 where it is not complete
round() {
  local f=$1 x=$2 e=$3 c=$4 runs=$5 size=$6 d=$7; shift 7
  if up $x $e; then env "$@" DELAYS=$d LIST=1 ALLLOG=1 PORT=5241 BUILD=$x PAR=${AT_ONCE:-2} SIZE=$size timeout ${LIMIT:-240} node del.mjs $c $runs $e > "$f" 2>&1; else echo "no server" > "$f"; fi
  down
  [ "$(grep -c '^  run ' "$f")" = $runs ] && ! grep -qE '^  ERROR|CRASH' "$f" || { ok=0; echo "  $(basename "$f") not complete"; grep -E '^  ERROR|CRASH' "$f" | head -3 | cut -c1-200; grep -E '^  (run|void) ' "$f" | cut -c1-700; }
  echo "  $(node round.cjs "$f"), free now $(free) GiB"
}
diag() {
  local n=$1 e size w c set ok=1 k low
  IFS=- read -r _ _ e size w c _ <<< "$n"
  case $w in RO) set="RO=50" ;; CPU) set="CPU=4" ;; BUSY) set="BUSY=30" ;; *) echo "unknown group $n"; exit 1 ;; esac
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  round "$OUT/r-released-1.txt" released $e $c 6 $size 120,220,400 $set
  for k in 1 2; do
    round "$OUT/r-change-plain$k.txt" change $e $c 6 $size 120,220,400 $set
    round "$OUT/r-change-log$k.txt" change $e $c 6 $size 120,220,400 $set HOLDLOG=1
  done
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  grep -q 'HOLD startJump' "$OUT"/r-change-log1.txt || { ok=0; echo "  NO HOLD LOG"; }
  grep -hE '^  (done|run) ' "$OUT"/r-change-*.txt | grep '^  run ' | cut -c1-160
  for k in plain log; do echo "RESULT $n $k: change $(cat "$OUT"/r-change-$k*.txt | grep -c '^  done BAD')/12 bad, of them at delay 400: $(cat "$OUT"/r-change-$k*.txt | grep '^  done BAD' | grep -c 'after 400')/4"; done
  echo "RESULT $n: released $(grep -c '^  done BAD' "$OUT/r-released-1.txt")/6 bad, change $(cat "$OUT"/r-change-*.txt | grep -c '^  done BAD')/24 bad, lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  # every wrong run of the change, then two good ones of delay 400
  node logs.cjs "$OUT"/r-change-log*.txt "$OUT"/r-change-plain*.txt
}
# halts <group> <runs a halt line is needed from> <round>...; a round: <kind>:<case>[:SET=value...]
halts() {
  local n=$1 want=$2 ok=1 k=0 one kind c low d=400 set="BUSY=30 AFTER=45,60,75"; shift 2
  [[ $n == halt-ro-* ]] && { d=120; set="RO=50"; }
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  for one in "$@"; do
    k=$((k + 1)); IFS=: read -r kind c one <<< "$one"
    # shellcheck disable=SC2086
    round "$OUT/r-change-$kind-$k.txt" change firefox $c ${RUNS:-6} 900x700 $d $set HOLDLOG=1 ${one//:/ }
  done
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  [ "$(cat "$OUT"/r-change-*.txt | grep -c 'HOLD halt: ')" -ge $want ] || { ok=0; echo "  A RUN WITHOUT THE HALT"; }
  node halt.cjs "$OUT"/r-change-*.txt
  echo "RESULT $n: lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  node logs.cjs "$OUT"/r-change-*.txt
}
halt() {
  local x
  case $1 in
    # the page's own halt, nothing exchanged
    halt-real-*) halts "$1" 12 real:B real:B ;;
    # a delete below the view during a jump from the middle: no wait for an earlier scroll
    halt-mid-try) halts "$1" 12 mid-now:Bmid:HALT=now mid-v1:Bmid:HALT=v1 ;;
    halt-mid-*) halts "$1" 12 mid:Bmid mid:Bmid ;;
    # size reports 50 ms late, the delete 120 ms after the click: before the jump has scrolled at all
    halt-ro-*)
      # three halts, 12 runs each, every job with another one first
      case $(( ${1##*-} % 3 )) in 0) x="now old glide" ;; 1) x="old glide now" ;; *) x="glide now old" ;; esac
      # shellcheck disable=SC2046
      halts "$1" 1 $(for x in $x $x; do echo "$x:B:HALT=$x"; done) ;;
    # a page zoomed out to half
    halt-zoom-*) halts "$1" 30 zoom-v1:B:HALT=v1:DSF=0.5 zoom-now:B:HALT=now:DSF=0.5 zoom-v1s:B:HALT=v1s:DSF=0.5 zoom-v1:B:HALT=v1:DSF=0.5 zoom-v1s:B:HALT=v1s:DSF=0.5 ;;
    *-swap) halts "$1" 36 v2:B:HALT=v2 now:B:HALT=now v1:B:HALT=v1 v2:B:HALT=v2 now:B:HALT=now v1:B:HALT=v1 ;;
    *) halts "$1" 36 v1:B:HALT=v1 now:B:HALT=now v2:B:HALT=v2 v1:B:HALT=v1 now:B:HALT=now v2:B:HALT=v2 ;;
  esac
}
# c | f1 to f8 | fx: a delete while a jump runs, nothing slowed; c in three calls of the change only
full() {
  local n=$1 ok=1 x k=0 d=20,60,220 runs=15 order="released change" low
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  case $n in
    c) for x in 20:20,60 20:20,60 12:120,220,400; do k=$((k + 1)); round "$OUT/r-change-$k.txt" change chromium B ${x%:*} 900x700 ${x#*:}; done ;;
    *) case $n in f[2468]) order="change released" ;; fx) d=120,400; runs=8 ;; esac
       for x in $order; do round "$OUT/r-$x.txt" $x firefox B $runs 900x700 $d; done ;;
  esac
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  cat "$OUT"/r-*.txt | grep '^  done BAD' | cut -c1-200
  echo "RESULT $n: released $(cat "$OUT"/r-released*.txt 2>/dev/null | grep -c '^  done BAD')/$(cat "$OUT"/r-released*.txt 2>/dev/null | grep -c '^  run ') bad, change $(cat "$OUT"/r-change*.txt | grep -c '^  done BAD')/$(cat "$OUT"/r-change*.txt | grep -c '^  run ') bad, lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  ! cat "$OUT"/r-change*.txt | grep -q '^  done BAD' || return 6
  [ $ok = 1 ]
}
# plain-<engine>-<RO|CPU|BUSY|NONE>-<part>: a jump with no delete, both builds in turn. It gives a rate and never stops.
plain() {
  local n=$1 e w part set ok=1 k order low x
  IFS=- read -r _ e w part <<< "$n"
  case $w in RO) set="RO=50" ;; CPU) set="CPU=4" ;; BUSY) set="BUSY=30" ;; NONE) set="NONE=0" ;; *) echo "unknown group $n"; exit 1 ;; esac
  order="released change"; [ $((part % 2)) = 0 ] && order="change released"
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  for k in 1 2; do for x in $order; do
    round "$OUT/r-$x-$k.txt" $x $e B 6 900x700 120 $set NODEL=1 STACK=14 $([ $x = change ] && echo HOLDLOG=1)
  done; done
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  grep -q 'delete nothing' "$OUT"/r-change-1.txt || { ok=0; echo "  NO MARK"; }
  for x in released change; do node first.cjs $x "$OUT"/r-$x-*.txt; echo "RESULT $n $x: $(cat "$OUT"/r-$x-*.txt | grep -c '^  done BAD')/12 bad, never moved $(cat "$OUT"/r-$x-*.txt | grep '^  done BAD' | grep -c 'NEVER MOVED')"; done
  echo "RESULT $n: lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  node known.cjs "$OUT"/r-change-*.txt
  # three logs are enough where all runs go wrong
  node logs.cjs "$OUT"/r-change-*.txt | awk '/^LOG /{ n++ } n <= 3'
  BADONLY=1 LONG=1 node logs.cjs "$OUT"/r-released-*.txt | awk '/^LOG /{ n++ } n <= 2'
}
# new-<engine>-<J2|W|WRO|SP|NP|P|CL>-<part>: what the reader does during a jump or a load, 12 runs a build in turn.
# J2 a second jump during the first one's glide, W a wheel right after a click on a far reply (WRO: size reports
# 50 ms late), SP a wheel as a saved place opens, NP the last newer page while the wheel turns, P the way to the present
# after a stopped jump, CL a list the browser takes to its end. No fault is known here. A VOID run did not hit its
# moment: at most 3 of 12 may.
# late-<engine>-<part>: case WL, the wheel once the jump's rows are in the page. Shown, not judged for zero: only a
# change with more bad runs than released stops the job. glide-<engine>-<part>: case WG, the same into a running glide.
# red-...: the same groups, to see them fail on a build with the faults: they never stop the job and count for nothing.
new() {
  local n=$1 e c part set=NONE=0 ok=1 k order low x
  IFS=- read -r _ e c part <<< "$n"
  [[ $n == late-* ]] && { part=$c; c=WL; }
  [[ $n == glide-* ]] && { part=$c; c=WG; }
  [ "$c" = WRO ] && { c=W; set=RO=50; }
  order="released change"; [ $((part % 2)) = 0 ] && order="change released"
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  for k in 1 2; do for x in $order; do
    round "$OUT/r-$x-$k.txt" $x $e $c 6 900x700 0 $set $([ $x = change ] && echo HOLDLOG=1)
  done; done
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  cat "$OUT"/r-*.txt | grep -E '^  (run|missed) ' | cut -c1-300
  for x in released change; do
    k=$(cat "$OUT"/r-$x-*.txt | grep '^  run ' | grep -c ': VOID '); [ "$k" -le 3 ] || ok=0
    echo "RESULT $n $x: void $k/12, wheel into a glide that had begun $(cat "$OUT"/r-$x-*.txt | grep '^  run ' | grep -c 'jump GLIDING')"
  done
  echo "RESULT $n: released $(cat "$OUT"/r-released-*.txt | grep -c '^  done BAD')/12 bad, change $(cat "$OUT"/r-change-*.txt | grep -c '^  done BAD')/12 bad, lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  if [[ $n == red-* ]]; then BADONLY=1 node logs.cjs "$OUT"/r-change-*.txt | awk '/^LOG /{ n++ } n <= 2'; else BADONLY=1 node logs.cjs "$OUT"/r-change-*.txt; fi
  BADONLY=1 node logs.cjs "$OUT"/r-released-*.txt | awk '/^LOG /{ n++ } n <= 1'
  [[ $n == red-* ]] && return 0
  if [[ $n =~ ^(late|glide)- ]]; then
    # one run a build with its log, good or bad
    for x in released change; do ONE=1 node logs.cjs "$OUT"/r-$x-1.txt; done
    [ $ok = 1 ] || return 1
    [ "$(cat "$OUT"/r-change-*.txt | grep -c '^  done BAD')" -le "$(cat "$OUT"/r-released-*.txt | grep -c '^  done BAD')" ] || return 6
    return 0
  fi
  ! cat "$OUT"/r-change-*.txt | grep -q '^  done BAD' || return 6
  [ $ok = 1 ]
}
stall() {
  local n=$1 e c s mid="" ok=1 k order low x f
  # one page at a time: a blocked main thread must not be another page's too. Void runs take longer.
  local AT_ONCE=1 LIMIT=420
  IFS=- read -r _ e c s <<< "$n"
  [[ $c =~ ^(older|gone|above|wheel)$ && $s =~ ^(none|250|mid|try)$ && ($c =~ ^(older|gone)$ || $s =~ ^(mid|try)$) ]] || { echo "unknown group $n"; exit 1; }
  local rounds="1 2" runs=6
  [ "$s" = try ] && rounds=1 runs=1 s=mid
  [ "$s" = mid ] && mid=MID=2 s=0 LIMIT=600
  [ "$s" = none ] && s=0
  rm -f "$OUT"/r-*; free > "$OUT/mem"
  (while sleep 3; do free >> "$OUT/mem"; done) & SAMPLER=$!
  for k in $rounds; do
    order="released change"; [ $k = 2 ] && order="change released"
    for x in $order; do
      round "$OUT/r-$x-$k.txt" $x $e $c $runs 900x700 0 STALL=$s $mid $([ $x = change ] && echo HOLDLOG=1)
    done
  done
  kill $SAMPLER 2>/dev/null; SAMPLER=""
  low=$(sort -n "$OUT/mem" | head -1); awk -v l="$low" 'BEGIN { exit !(l >= 8) }' || ok=0
  cat "$OUT"/r-*.txt | grep -E '^  (run|void) ' | cut -c1-1400
  for x in released change; do
    echo "RESULT $n $x: bad $(cat "$OUT"/r-$x-*.txt | grep -c '^  done BAD')/$((runs * $(wc -w <<< "$rounds"))), early $(cat "$OUT"/r-$x-*.txt | grep '^  run ' | grep -c ', EARLY '), void attempts $(cat "$OUT"/r-$x-*.txt | grep -cE '^  void |^  run .*: VOID '), runs still void $(cat "$OUT"/r-$x-*.txt | grep '^  run ' | grep -c ': VOID ')"
    [ -z "$mid" ] || { f=$(cat "$OUT"/r-$x-*.txt | grep -E '^  (run|void) '); echo "RESULT $n $x: landed mid-glide in $(echo "$f" | grep -c ', MID-GLIDE ') of $(echo "$f" | grep -c .) attempts"; }
    [ -z "$mid" ] || { f=$(cat "$OUT"/r-$x-*.txt | grep '^  run ' | grep -v ': VOID '); echo "RESULT $n $x: jump after a notch: $(echo "$f" | grep -c ', notch JUMP') of $(echo "$f" | grep -c .), largest $(echo "$f" | grep -oE 'notch off -?[0-9]+' | awk '{ v = $3 < 0 ? -$3 : $3; if (v > m) m = v } END { print m + 0 }') px"; echo "RESULT $n $x: seam gap: $(echo "$f" | grep -c ', seam GAP') of $(echo "$f" | grep -c .), short of end: $(echo "$f" | grep -c ', SHORT OF END') of $(echo "$f" | grep -c .)"; }
  done
  if [ "$c" = wheel ]; then
    for x in released change; do echo "RESULT $n $x: from end at the notch -> as the target went -> at rest: $(cat "$OUT"/r-$x-*.txt | grep '^  run ' | grep -oE 'READER -?[0-9]+( -> -?[0-9]+)+' | cut -c8- | paste -sd, -)"; done
  fi
  echo "RESULT $n: lowest free $low GiB, $([ $ok = 1 ] && echo valid || echo "NOT VALID")"
  [ -z "$mid" ] || node short.cjs "$OUT"/r-released-*.txt "$OUT"/r-change-*.txt
  # the logs of two wrong runs of each build
  for x in released change; do BADONLY=1 node logs.cjs "$OUT"/r-$x-*.txt | awk '/^LOG /{ n++ } n <= 2'; done
}
# clips: two short clips for the pull request, released beside the change. Released is run up to 8 times until it goes
# wrong, the change once. Only the two finished clips are left in $CLIPS.
clips() {
  local x c name set k
  command -v ffmpeg > /dev/null || { sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg > /dev/null; } || return 1
  mkdir -p "$OUT/clip" "$CLIPS"
  for x in released change; do
    up $x chromium || return 1
    for c in CLIPC CLIPB; do
      name=one; set=NONE=0; [ $c = CLIPB ] && { name=two; set=CPU=4; }
      for k in 1 2 3 4 5 6 7 8; do
        env $set CLIP="$OUT/clip" SOURCES="$CHANGE" LIST=1 PORT=5241 BUILD=$x SIZE=900x700 timeout 150 node del.mjs $c 1 chromium > "$OUT/clip.txt" 2>&1
        grep -E '^  (says|done|ERROR)' "$OUT/clip.txt" | cut -c1-1500
        grep -qE '^  ERROR|^  done ERR' "$OUT/clip.txt" && { echo "STOP: no clip"; return 1; }
        [ $x = change ] && { grep -q '^  done ok' "$OUT/clip.txt" || { echo "STOP: a wrong run of the change in $c"; return 6; }; break; }
        grep -q '^  done BAD' "$OUT/clip.txt" && break
        [ $k = 8 ] && { echo "STOP: released did not go wrong in 8 runs of $c"; return 1; }
      done
      echo "RESULT $c $x: run $k is the clip"
    done
    down
  done
  for name in one two; do
    k=1; [ $name = two ] && k=3
    ffmpeg -v error -y -ss "$(cat "$OUT/clip/$name-released.from")" -i "$OUT/clip/$name-released.webm" -ss "$(cat "$OUT/clip/$name-change.from")" -i "$OUT/clip/$name-change.webm" \
      -filter_complex "[0:v]trim=duration=3.6,setpts=$k*(PTS-STARTPTS),pad=iw+8:ih[a];[1:v]trim=duration=3.6,setpts=$k*(PTS-STARTPTS)[b];[a][b]hstack,format=yuv420p" \
      -map_metadata -1 -r 25 -c:v libx264 -crf 24 "$CLIPS/clip-$name.mp4" || return 1
  done
  ls -l "$CLIPS" | awk '{ print "  " $5, $9 }'
}
# rows: the failed-load rows, released beside the change. What overlaps, what is cut, what moves and where the focus
# goes, in Chromium and Firefox; 12 pictures a build from Chromium, the only thing left in $CLIPS/rows. A page where
# the change moves a row in view, or covers or cuts a button, stops the job.
rows() {
  local x e rc=0 MARK=handleRetryOpening MARKED=useChatArea.ts
  mkdir -p "$CLIPS/rows" || return 1
  for x in released change; do for e in chromium firefox; do
    up $x $e || return 1
    env SHOTS="$CLIPS/rows" SOURCES="$CHANGE" LIST=1 PORT=5241 BUILD=$x timeout 600 node del.mjs ROWS 1 $e > "$OUT/rows.txt" 2>&1
    down
    grep -E '^  (rows|says|done|ERROR)' "$OUT/rows.txt" | cut -c1-600
    grep -q '^  done ' "$OUT/rows.txt" || { echo "STOP: no result for $x $e"; grep -E 'Error' "$OUT/rows.txt" | head -5 | cut -c1-200; return 1; }
    echo "RESULT rows $x $e: $(grep '^  done ' "$OUT/rows.txt" | cut -d: -f2- | cut -c1-400)"
    if [ $x = change ]; then grep -q '^  done ok' "$OUT/rows.txt" || rc=6; else grep -q '^  done ok' "$OUT/rows.txt" || rc=1; fi
  done; done
  echo "RESULT rows: $(ls "$CLIPS/rows" | grep -c '^rows-before-') pictures before, $(ls "$CLIPS/rows" | grep -c '^rows-after-') after"
  echo "RESULT rows: $(ls "$CLIPS/rows" | grep -c '^first-') pictures of the first message"
  [ "$(ls "$CLIPS/rows" | grep -c '^rows-')" = 24 ] && [ "$(ls "$CLIPS/rows" | grep -c '^first-')" = 4 ] || { [ $rc = 6 ] || rc=1; }
  return $rc
}
# hoverbar-chromium, hoverbar-firefox: the hover bar over a reply quote, released beside the change: what of a quote it takes, real presses and
# taps, its end buttons, the row below, and 9 pictures a build from Chromium, the only thing left in $CLIPS/hoverbar.
# The released build must show the fault and the change must not.
hoverbar() {
  local x e rc=0 MARK='const quoted' MARKED=MessageItem.tsx
  mkdir -p "$CLIPS/hoverbar" || return 1
  for x in released change; do for e in $1; do
    up $x $e || return 1
    env SHOTS="$CLIPS/hoverbar" SOURCES="$CHANGE" LIST=1 PORT=5241 BUILD=$x timeout 780 node del.mjs HOVER 1 $e > "$OUT/hover.txt" 2>&1
    down
    grep -E '^  (hover|says|done|ERROR)' "$OUT/hover.txt" | cut -c1-900
    grep -q '^  done ' "$OUT/hover.txt" || { echo "STOP: no result for $x $e"; grep -E 'Error' "$OUT/hover.txt" | head -5 | cut -c1-200; return 1; }
    echo "RESULT hoverbar $x $e: $(grep '^  done ' "$OUT/hover.txt" | cut -d: -f2- | cut -c1-2500)"
    ! grep -q ': ERROR ' "$OUT/hover.txt" || rc=1
    if [ $x = change ]; then grep -q '^  done ok' "$OUT/hover.txt" || rc=6; else grep -q '^  done BAD' "$OUT/hover.txt" || rc=1; fi
  done; done
  [ $1 = firefox ] || [ "$(ls "$CLIPS/hoverbar" | grep -c '\.png$')" = 18 ] || { echo "STOP: not 18 pictures"; [ $rc = 6 ] || rc=1; }
  return $rc
}
# jumpf-chromium, jumpf-firefox: a jump that fails, "Try again" and "Jump to present", released beside the change: what
# is said, what moves and where the focus goes, and 9 pictures a build from Chromium, the only thing left in $CLIPS/jumpf.
jumpf() {
  local x e=$1 rc=0 MARK='data-toast-avoid' MARKED=ChatJumpToPresent.tsx
  mkdir -p "$CLIPS/jumpf" || return 1
  for x in released change; do
    up $x $e || return 1
    env SHOTS="$CLIPS/jumpf" SOURCES="$CHANGE" LIST=1 PORT=5241 BUILD=$x timeout 780 node del.mjs JUMPF 1 $e > "$OUT/jumpf.txt" 2>&1
    down
    grep -E '^  (jumpf|says|done|ERROR)' "$OUT/jumpf.txt" | cut -c1-900
    grep -q '^  done ' "$OUT/jumpf.txt" || { echo "STOP: no result for $x $e"; grep -E 'Error' "$OUT/jumpf.txt" | head -5 | cut -c1-200; return 1; }
    echo "RESULT jumpf $x $e: $(grep '^  done ' "$OUT/jumpf.txt" | cut -d: -f2- | cut -c1-2500)"
    ! grep -q ': ERROR ' "$OUT/jumpf.txt" || rc=1
    if [ $x = change ]; then grep -q '^  done ok' "$OUT/jumpf.txt" || rc=6; else grep -q '^  done BAD' "$OUT/jumpf.txt" || rc=1; fi
  done
  [ $e = firefox ] || [ "$(ls "$CLIPS/jumpf" | grep -c '\.png$')" = 18 ] || { echo "STOP: not 18 pictures"; [ $rc = 6 ] || rc=1; }
  return $rc
}
# barcause-chromium, barcause-firefox: why a row comes without its bar, on the released build only. Never fails for it.
barcause() {
  local e=$1 MARK='data-toast-avoid' MARKED=ChatJumpToPresent.tsx
  up released $e || return 1
  env SOURCES="$CHANGE" LIST=1 PORT=5241 BUILD=released timeout 900 node del.mjs BARCAUSE 1 $e > "$OUT/barcause.txt" 2>&1
  down
  grep -E '^  (barcause|done|ERROR)' "$OUT/barcause.txt" | cut -c1-1200
  grep -q '^  done ok' "$OUT/barcause.txt" || { echo "STOP: no result"; grep -E 'Error' "$OUT/barcause.txt" | head -5 | cut -c1-200; return 1; }
  echo "RESULT barcause $e: $(grep '^  done ' "$OUT/barcause.txt" | cut -d: -f2-)"
}
# bartime-*, barsweep-* (chromium, firefox): the hover bar after a row's time was hovered, released beside the change. In Chromium the
# released build must show the fault; the change must not in either.
bartime() {
  local x c=$1 e=$2 rc=0 MARK='absolute inset-0' MARKED=MessageItem.tsx
  for x in released change; do
    up $x $e || return 1
    shots=; [ $c = BARARMED ] && shots="$CLIPS/bararmed" && mkdir -p "$shots"
    env SHOTS="$shots" SOURCES="$CHANGE" LIST=1 PORT=5241 BUILD=$x timeout 1100 node del.mjs $c 1 $e > "$OUT/bartime.txt" 2>&1
    down
    grep -E '^  (bartime|says|done|ERROR)' "$OUT/bartime.txt" | cut -c1-900
    grep -q '^  done ' "$OUT/bartime.txt" || { echo "STOP: no result for $x $e"; grep -E 'Error' "$OUT/bartime.txt" | head -5 | cut -c1-200; return 1; }
    echo "RESULT $c $x $e: $(grep '^  done ' "$OUT/bartime.txt" | cut -d: -f2- | cut -c1-6000)"
    ! grep -q 'ERROR' "$OUT/bartime.txt" || rc=1
    if [ $x = change ]; then grep -q '^  done ok' "$OUT/bartime.txt" || rc=6; elif [ $c$e = BARTIMEchromium ]; then grep -q '^  done BAD' "$OUT/bartime.txt" || rc=1; fi
  done
  return $rc
}
OVER=0
for n in "$@"; do
  echo "GROUP $n $(date -u +%T)"
  [[ $n == plain-* ]] && { plain "$n"; continue; }
  [[ $n == diag-* ]] && { diag "$n"; continue; }
  [[ $n == stall-* ]] && { stall "$n"; continue; }
  [[ $n == clips ]] && { clips || exit $?; continue; }
  [[ $n == rows ]] && { rows || exit $?; continue; }
  [[ $n == bartime-* ]] && { bartime BARTIME "${n#bartime-}" || exit $?; continue; }
  [[ $n == bararmed-* ]] && { bartime BARARMED "${n#bararmed-}" || exit $?; continue; }
  [[ $n == barsweep-* ]] && { bartime BARSWEEP "${n#barsweep-}" || exit $?; continue; }
  [[ $n == barcause-* ]] && { barcause "${n#barcause-}" || exit $?; continue; }
  [[ $n == jumpf-* ]] && { jumpf "${n#jumpf-}" || exit $?; continue; }
  [[ $n == hoverbar-* ]] && { hoverbar "${n#hoverbar-}" || exit $?; continue; }
  if [[ $n == halt-* ]]; then
    halt "$n"
    [[ $n =~ ^halt-(real|mid-[0-9]) ]] && cat "$OUT"/r-change-*.txt | grep -q '^  done BAD' && { echo "STOP: a wrong run of the change in $n"; exit 6; }
    continue
  fi
  run=group; [[ $n =~ ^(c|fx|f[1-8])$ ]] && run=full; [[ $n =~ ^(new|red|late|glide)- ]] && run=new
  $run "$n"; rc=$?
  [ $rc = 1 ] && { echo "again: $n"; $run "$n"; rc=$?; }
  [ $rc = 6 ] && { echo "STOP: a wrong run of the change in $n"; exit 6; }
done
echo "DONE $(date -u +%T)"
[ $OVER = 0 ]
