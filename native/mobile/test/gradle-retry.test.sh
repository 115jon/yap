#!/usr/bin/env bash
# build.sh and bundle.sh try Gradle again for a refused or dropped download,
# and for nothing else (gradle-retry.sh):
#
#   bash native/mobile/test/gradle-retry.test.sh
#
# Runs the real scripts with a fake gradlew, cmake, pwsh and python3: no
# Gradle, Qt or Android SDK needed.
set -uo pipefail
mobile="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export FAKE_DIR="$tmp/fake"
export YAP_TEST_GRADLE_RETRY_WAITS="0 0 0"
export YAPM="$tmp/yapm" ANDROID_SDK_ROOT="$tmp/sdk" ANDROID_NDK_ROOT="$tmp/ndk"
export QT_TARGET_ROOT="$tmp/qt" QT_HOST_PATH="$tmp/host"
unset QT_ANDROID_ROOT GRADLE_USER_HOME CMAKE_BUILD_PARALLEL_LEVEL
mkdir -p "$FAKE_DIR" "$tmp/bin" "$tmp/sdk" "$tmp/ndk" "$tmp/qt/bin" "$tmp/host/bin" \
  "$tmp/stage/libs/x86_64" "$tmp/stage/assets/licenses" "$tmp/stage/res/values"

script() { # <path>: an executable bash script from stdin
  { echo '#!/usr/bin/env bash'; cat; } >"$1"
  chmod +x "$1"
}

# One try of the fake Gradle: the case's output, or success on the second
# try when the case says so.
script "$tmp/bin/fake-try" <<'SH'
echo x >>"$FAKE_DIR/tries"
if [[ -e "$FAKE_DIR/then-ok" && $(($(wc -l <"$FAKE_DIR/tries"))) -gt 1 ]]; then
  echo "BUILD SUCCESSFUL"
  exit 0
fi
cat "$FAKE_DIR/output" >&2
exit "$1"
SH
script "$tmp/stage/gradlew" <<'SH'
fake-try 7 || exit
mkdir -p build/outputs/bundle/release
: >build/outputs/bundle/release/app.aab
SH
script "$tmp/bin/cmake" <<'SH'
if [[ "$1" != --build ]]; then
  echo x >>"$FAKE_DIR/configures"
  while [[ $# -gt 1 && "$1" != -B ]]; do shift; done
  mkdir -p "$2/android-build"
  : >"$2/build.ninja"
  exit 0
fi
# One build step per try: the compilers' output, then androiddeployqt's.
[[ " $* " == *" --target apk "* ]] ||
  { echo "fake cmake: unexpected $*" >&2; exit 99; }
[[ ! -e "$FAKE_DIR/compiler" ]] || cat "$FAKE_DIR/compiler"
fake-try 14
SH
script "$tmp/bin/pwsh" <<<'exit 0'
script "$tmp/bin/python3" <<<'cat >/dev/null'
script "$tmp/host/bin/qmake" <<<'echo linux-g++'
export PATH="$tmp/bin:$PATH"
printf 'qtTargetAbiList=x86_64\n' >"$tmp/stage/gradle.properties"
echo '<resources/>' >"$tmp/stage/res/values/libs.xml"
printf 'HostPrefix=a\n' >"$tmp/qt/bin/target_qt.conf"

# ── Gradle's output, per case ────────────────────────────────────────────

url="https://repo.example.invalid/maven2/com/example/lib/1.0/lib-1.0.pom"

went_wrong() { # <cause lines from stdin>: one failed build's report
  printf '\nFAILURE: Build failed with an exception.\n\n* What went wrong:\n'
  printf "A problem occurred configuring root project 'android-build'.\n"
  cat
  printf '\n* Try:\n> Run with --stacktrace option to get the stack trace.\n'
  printf '> Get more help at https://help.gradle.org.\n\nBUILD FAILED in 10s\n'
}

resolve() { # <innermost cause>: a library that did not resolve
  cat <<EOF
> Could not resolve all artifacts for configuration 'classpath'.
   > Could not resolve com.example:lib:1.0.
     Required by:
         buildscript of root project 'android-build' > com.example:plugin:9.0.0
      > Could not resolve com.example:lib:1.0.
         > Could not get resource '$url'.
            > $1
EOF
}

status_code() { echo "Could not GET '$url'. Received status code $1 from server: $2"; }
refused429() {
  { resolve "$(status_code 429 'Too Many Requests')"
    echo "> There are 44 more failures with identical causes."; } | went_wrong
}
compile_task="> Compilation failed; see the compiler error output for details."

fixture() {
  case "$1" in
    429) refused429 ;;
    429-crlf) refused429 | sed 's/$/\r/' ;;
    503-disabled)
      went_wrong <<EOF
> Could not resolve all files for configuration ':releaseRuntimeClasspath'.
   > Could not resolve com.example:other:2.0.
      > Repository MavenRepo is disabled due to earlier error below:
   > Could not resolve com.example:lib:1.0.
      > Could not get resource '$url'.
         > $(status_code 503 'Service Unavailable')
EOF
      ;;
    timeout)
      resolve "Could not GET '$url'.
               > Read timed out" | went_wrong
      ;;
    reset)
      resolve "Could not GET '$url'.
               > Connection reset" | went_wrong
      ;;
    wrapper-503)
      echo "Downloading https://services.example.invalid/gradle-bin.zip"
      echo "Exception in thread \"main\" java.io.IOException: Server returned HTTP response code: 503 for URL: $url"
      echo "	at org.gradle.wrapper.Download.download(Download.java:1)"
      ;;
    wrapper-403)
      echo "Exception in thread \"main\" java.io.IOException: Server returned HTTP response code: 403 for URL: $url"
      echo "	at org.gradle.wrapper.Download.download(Download.java:1)"
      ;;
    wrapper-checksum) echo "Verification of Gradle distribution failed!" ;;
    compile)
      echo "Main.java:3: error: cannot find symbol"
      went_wrong <<<"$compile_task"
      ;;
    checksum)
      went_wrong <<EOF
> Could not resolve all files for configuration ':releaseRuntimeClasspath'.
   > Dependency verification failed for configuration ':releaseRuntimeClasspath'
     One artifact failed verification: lib-1.0.jar (com.example:lib:1.0)
EOF
      ;;
    both-reports)
      refused429
      went_wrong <<<"$compile_task"
      ;;
    both-causes)
      { resolve "$(status_code 429 'Too Many Requests')"
        echo "   > Could not find com.example:gone:1.0."; } | went_wrong
      ;;
    401) resolve "$(status_code 401 Unauthorized)" | went_wrong ;;
    403) resolve "$(status_code 403 Forbidden)" | went_wrong ;;
    404)
      went_wrong <<EOF
> Could not resolve all artifacts for configuration 'classpath'.
   > Could not find com.example:lib:1.0.
     Searched in the following locations:
       - $url
EOF
      ;;
    other-timeout)
      went_wrong <<EOF
> A failure occurred while executing a build action.
   > Read timed out
EOF
      ;;
  esac
}

# ── Cases ────────────────────────────────────────────────────────────────

failed=0

case_setup() { # <fixture> [then-ok]
  rm -f "$FAKE_DIR"/*
  fixture "$1" >"$FAKE_DIR/output"
  [[ -z "${2:-}" ]] || : >"$FAKE_DIR/then-ok"
}

count() { [[ -f "$FAKE_DIR/$1" ]] && echo $(($(wc -l <"$FAKE_DIR/$1"))) || echo 0; }

check() { # <name> <exit code> <tries> <retry lines>
  local got
  got="$status $(count tries) $(grep -c '^gradle-retry:' "$tmp/log")"
  if [[ "$got" == "$2 $3 $4" ]]; then
    echo "ok    $1"
  else
    echo "FAIL  $1: exit code, tries, retry lines were $got, expected $2 $3 $4"
    failed=1
  fi
}

bundle() {
  status=0
  bash "$mobile/bundle.sh" merge "$tmp/out/app.aab" "$tmp/stage" >"$tmp/log" 2>&1 || status=$?
}

app() {
  status=0
  bash "$mobile/build.sh" x86_64 Release >"$tmp/log" 2>&1 || status=$?
}

for name in 429 429-crlf 503-disabled timeout reset wrapper-503; do
  case_setup "$name" then-ok
  bundle
  check "bundle: $name, then OK" 0 2 1
done

case_setup 429
bundle
check "bundle: refused every time" 7 4 3
# Every try's output stays in the log.
shown=$(grep -c 'status code 429' "$tmp/log")
[[ "$shown" == 4 ]] || { echo "FAIL  bundle: the log shows $shown of 4 tries"; failed=1; }

for name in compile checksum both-reports both-causes 401 403 404 other-timeout \
  wrapper-403 wrapper-checksum; do
  case_setup "$name" then-ok
  bundle
  check "bundle: $name, one try" 7 1 0
done

case_setup 429 then-ok
app
check "app: 429, then OK" 0 2 1
[[ "$(count configures)" == 1 ]] || { echo "FAIL  app: configured $(count configures) times"; failed=1; }

case_setup 429
app
check "app: refused every time" 14 4 3

case_setup compile then-ok
app
check "app: compile error in packaging, one try" 14 1 0

# The same step compiles the app, so a try's output holds the compilers' too.
compiler_noise() {
  cat <<'EOF'
   Compiling yap-ui v1.0.0 (/src/yap-ui)
warning: unused variable: `lib`
  --> src/bridge.rs:3:9
main.cpp:7:3: warning: 'x' is deprecated [-Wdeprecated-declarations]
===
EOF
}

case_setup 429 then-ok
compiler_noise >"$FAKE_DIR/compiler"
app
check "app: 429 after compiler warnings, then OK" 0 2 1

# A fault before Gradle runs leaves no report: nothing to try again, not even
# for cargo's own refused download.
for fault in "main.cpp:7:3: error: use of undeclared identifier 'x'" \
  'error[E0425]: cannot find value `x` in this scope' \
  "error: failed to download from $url: got 429"; do
  case_setup 429
  compiler_noise >"$FAKE_DIR/compiler"
  echo "$fault" >"$FAKE_DIR/output"
  app
  check "app: ${fault%%:*} before Gradle, one try" 14 1 0
done

if ((failed)); then
  echo "--- the last case's log"
  cat "$tmp/log"
  exit 1
fi
echo "all passed"
