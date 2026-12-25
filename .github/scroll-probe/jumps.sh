#!/usr/bin/env bash
# Far jumps on one build of the list, with a trace of each case's first try that lands off. CI only: it moves the
# released checkout to the group's commit.
# usage: jumps.sh <change checkout> <released checkout> <group>...
# group: jumps-<chromium|firefox>-<commit>[:<case>,<case>...]  (5 tries a case)
#        again-<chromium|firefox>-<commit>                      (the second delete, 3 tries a case)
#        edge-<chromium|firefox>-<commit>                       (1 to 4 rows under a picture, at once and late, 3 tries)
#   <commit> is one of the table below; the cases are JUMPS in list-returns.mjs.
# For the fix (builds: main = 73c340c9a, fix = main with fix.patch, snap = fix without the one going on, snap.cjs):
#        pass-<engine>-<build>-<now|a500|a1500>-<down|up>   (targets 1 to 4 rows under a picture of no known size,
#            5 tries; the picture at once, or 500 ms / 1.5 s after the list first rested)
#        ctl-<engine>-<build>    (no picture near, and a sized picture just above; 5 tries)
#        shot-<engine>-<build>   (one clip of the target just under the picture, at once; $CLIPS/jump-*.webm)
#        ctl-<engine>-<build>:d536-own,det-end (judged by the target's top edge after the arrival, within 1 px)
# Prints TRY per try, TRACE for a case's first try and its first off by more than 50 px, SUMMARY per case,
# PAGEERROR once. The list library of the released checkout is made to report what it decides (virtua-hook.cjs).
# Exits 1 where a case is short of tries or a build is not the one asked for.
set -u
[ "${CI:-}" = true ] || { echo "CI only"; exit 1; }
RELEASED=$2; shift 2
cd "$(dirname "$0")" || exit 1
SCRIPTS=$PWD
LOCK=4ac2fa547f05c681a79e17a790000494235af4c7
OUT=$(mktemp -d)
SERVER=
down() {
  [ -n "$SERVER" ] && kill -- -"$SERVER" 2>/dev/null; SERVER=
  for _ in $(seq 40); do curl -s -o /dev/null --max-time 2 http://127.0.0.1:5241/ || return 0; sleep 0.5; done
  echo "the server did not stop"; exit 3
}
trap down EXIT

# commit: full id, chat tree, list and hold blobs, and which of three strings its served code has
build() {
  case $1 in
    25cc80d42) FULL=25cc80d42ed1e93dd49dd6761df129f4a8620d8a TREE=c13cc492a9333bc7c5c2b753762abf1fad3f0444
      VML=e6231d612c37ea8070a560115a5b6d3857b225ae HOLD=dd550294f795c3875badef12d2b735a07d126a1c MARKS=nnn ;;
    936c04d95) FULL=936c04d958159112e36e32847c145351231f3fa5 TREE=e00a67db7275988c355e80bcf0603f34cd1f10af
      VML=53880a2afa903132061d336b564511001b5cf0e8 HOLD=d81983d44884a72773e5bdd480e22e717cbf5049 MARKS=nyn ;;
    dc4ebb533) FULL=dc4ebb533853e9cdf333d38f057260833234f0ca TREE=0d29d2371b7b66e6b170fe5de3b994977b10da0e
      VML=d76c44d5256b74620b76ee85e8c173eb76404a03 HOLD=2128f51f4e93ed62fb27eb6f8719e7c11bb26a43 MARKS=nyy ;;
    610e01cdb) FULL=610e01cdb932afc173e356a3f753d31e5f853416 TREE=ac81c397a40b0471d233b0bb5c66b569bdaf801e
      VML=f7160a29ac596f95bcf1a4d3879230b5d75cb998 HOLD=1031019ea1a84dd2f8b42e285dc24450e2ea4615 MARKS=yyy ;;
    main | fix | snap) FULL=73c340c9a35937e1d5519435399d176fb1c86114 TREE=ac81c397a40b0471d233b0bb5c66b569bdaf801e
      VML=f7160a29ac596f95bcf1a4d3879230b5d75cb998 HOLD=1031019ea1a84dd2f8b42e285dc24450e2ea4615 MARKS=yyy ;;
    *) echo "no build $1 in the table"; return 1 ;;
  esac
  # what the served and written files are after the patch
  case $1 in
    fix | snap) FIXVML=efcf8bf14c08012236560ecabb3615a0bac563f7 FIXHOLD=3fb908003306a4cce183b72536d10329b70a17de
      FIXPLACE=fb331a7f2d424e384e56625230ab8b2bd1c4ca10 ;;
  esac
  [ "$1" != snap ] || FIXHOLD=8d3b3567e9ce2d65c83672b71558ae228cb1559c
}
# $1: fix or snap
patched() {
  local r=$RELEASED
  git -C "$r" apply "$SCRIPTS/fix.patch" || return 1
  [ "$1" != snap ] || node "$SCRIPTS/snap.cjs" "$r/src/components/chat/list-hold.ts" || return 1
  [ "$(git -C "$r" hash-object src/components/chat/VirtualMessageList.tsx)" = "$FIXVML" ] &&
    [ "$(git -C "$r" hash-object src/components/chat/list-hold.ts)" = "$FIXHOLD" ] &&
    [ "$(git -C "$r" hash-object src/components/chat/hold-place.tsx)" = "$FIXPLACE" ]
}
checkout() {
  local r=$RELEASED
  git -C "$r" fetch -q --no-tags --depth=1 origin "$FULL" || return 1
  git -C "$r" checkout -q -f --detach "$FULL" || return 1
  git -C "$r" apply "$SCRIPTS/page.patch" || return 1
  [ "$(git -C "$r" rev-parse HEAD)" = "$FULL" ] &&
    [ "$(git -C "$r" rev-parse HEAD:src/components/chat)" = "$TREE" ] &&
    [ "$(git -C "$r" rev-parse HEAD:pnpm-lock.yaml)" = "$LOCK" ] &&
    [ "$(git -C "$r" hash-object src/components/chat/VirtualMessageList.tsx)" = "$VML" ] &&
    [ "$(git -C "$r" hash-object src/components/chat/list-hold.ts)" = "$HOLD" ] &&
    [ -z "$(git -C "$r" status --porcelain src/components/chat)" ]
}
has() { grep -qF "$1" "$2" && printf y || printf n; }
up() {
  setsid bash -c "cd '$RELEASED' && exec env CI=true RALPH_AUTH=dev node node_modules/vite/bin/vite.js dev --force --host 127.0.0.1 --port 5241 --strictPort" > "$OUT/dev.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 90); do curl -sf -o /dev/null --max-time 60 "http://127.0.0.1:5241/ui-fixtures?surface=shell-chat&theme=light" && break; sleep 1; done
  curl -sf --max-time 30 -o "$OUT/hold.js" http://127.0.0.1:5241/src/components/chat/list-hold.ts &&
    curl -sf --max-time 30 -o "$OUT/list.js" http://127.0.0.1:5241/src/components/chat/VirtualMessageList.tsx ||
    { echo "no server"; return 1; }
  got=$(has 'keepRow(' "$OUT/hold.js")$(has 'meant(' "$OUT/hold.js")$(has 'useHeldPage' "$OUT/list.js")
  [ "$got" = "$MARKS" ] || { echo "the served build has $got, not $MARKS"; return 1; }
  got=$(has 'holdAim(' "$OUT/hold.js")
  [ "$got" = "$HELD" ] || { echo "the served hold of a jump's target: $got, not $HELD"; return 1; }
}

rc=0
for group in "$@"; do
  echo "GROUP $group $(date -u +%T)"
  rest=${group#*-}
  cases=
  case $rest in *:*) cases=${rest#*:}; rest=${rest%%:*} ;; esac
  engine=${rest%-*}
  sha=${rest##*-}
  when= dir= passing= clip= HELD=n
  case $group in
    pass-*) IFS=- read -r _ engine sha when dir <<< "${group%%:*}" ;;
    ctl-*|shot-*) IFS=- read -r _ engine sha <<< "${group%%:*}" ;;
  esac
  case $sha in fix|snap) HELD=y ;; esac
  case $engine in chromium|firefox) ;; *) echo "unknown group $group"; exit 1 ;; esac
  case $group in
    pass-*)
      case $dir in down) rows="537 538 539 540" letter=d ;; up) rows="353 354 355 356" letter=u ;; *) echo "unknown group $group"; exit 1 ;; esac
      case $when in now) late= ;; a500|a1500) late=-$when ;; *) echo "unknown group $group"; exit 1 ;; esac
      runs=5 passing=1
      for row in $rows; do cases=${cases:+$cases,}$letter$row$late; done ;;
    ctl-*) runs=5 passing=1; : "${cases:=d552,d550,u345,u346}" ;;
    shot-*) runs=1; : "${cases:=d537}"
      mkdir -p "${CLIPS:?}" || exit 1
      clip=$CLIPS/jump-$engine-$sha.webm ;;
    jumps-*) runs=5; : "${cases:=d448,d436,d494,d540,d552,d540-small,d540-delete,d540-older,u345,u356}" ;;
    again-*) runs=3; : "${cases:=again,block,u345-delete}" ;;
    edge-*) runs=3; : "${cases:=d537,d538,d539,d540,d537-late,d538-late,d539-late,d540-late}" ;;
    *) echo "unknown group $group"; exit 1 ;;
  esac
  build "$sha" || exit 1
  down
  checkout || { echo "the checkout is not $sha"; exit 1; }
  case $sha in fix|snap) patched "$sha" || { echo "the patched build is not $sha"; exit 1; } ;; esac
  node "$SCRIPTS/virtua-hook.cjs" "$RELEASED/node_modules/virtua/lib/index.js" || exit 1
  up || exit 1
  # one short run to warm the server up; not counted
  PORT=5241 BUILD=warm SIZE=900x700 CASES=u345 timeout 180 node list-returns.mjs jumps 1 chromium > /dev/null 2>&1 || true
  echo "served $FULL chat files $TREE marks $MARKS"
  env PORT=5241 BUILD="$sha" SIZE=900x700 CASES="$cases" PASS="$passing" CLIP="$clip" \
    timeout 540 node list-returns.mjs jumps $runs "$engine" > "$OUT/raw.txt" 2>&1
  run=$?
  echo "run: exit $run"
  [ $run = 0 ] || rc=1
  grep -E '^(TRY|TRACE|SUMMARY|PAGEERROR) ' "$OUT/raw.txt" | cut -c1-340
  grep -m3 'Error' "$OUT/raw.txt" | grep -vE '^(TRY|TRACE|SUMMARY|PAGEERROR) ' | cut -c1-200 | sed -E 's#[a-z]+://[^ )]+#<address>#g; s#(/[[:alnum:]_.@-]+){2,}#<path>#g'
done
echo "DONE $(date -u +%T)"
exit $rc
