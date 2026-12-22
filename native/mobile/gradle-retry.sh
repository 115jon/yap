# Tries a Gradle call again when a library download was refused or dropped
# (429, 5xx, timeout, connection reset), and for nothing else: any other
# fault in the same output fails at once. Sourced by build.sh and bundle.sh.

# Succeeds when the output shows such downloads and no other fault: every
# innermost cause of every "What went wrong" report. Without a report, only
# the wrapper's own download of Gradle counts.
gradle_download_refused() { # <log>
  awk '
    function judge(   i, text, fetching) {
      if (!depth) return
      text = cause[depth]
      if (text ~ /^There (is|are) [0-9]+ more failures? with identical causes/) return
      if (text ~ /^Repository .* is disabled due to earlier error below/) return
      for (i = 1; i <= depth; i++)
        if (cause[i] ~ /Could not (GET|HEAD|get resource|download)/) fetching = 1
      if (text ~ /Received status code (408|429|5[0-9][0-9]) from server/) refused++
      else if (fetching && text ~ /timed out|Connection reset|Broken pipe|failed to respond|Premature end of|terminated the handshake/) refused++
      else other++
    }
    function finish() {
      if (!inside) return
      judge()
      if (!causes) other++
      inside = depth = causes = 0
    }
    { sub(/\r$/, "") }
    /^\* |^BUILD (FAILED|SUCCESSFUL)|^FAILURE:|^=+$/ { finish() }
    /^\* What went wrong:/ { inside = 1; reports++; next }
    # The causes are a tree, by indent; a line with nothing under it is a leaf.
    inside && /^ *> / {
      match($0, /^ */)
      indent = RLENGTH
      if (depth && indent <= at[depth]) judge()
      while (depth && indent <= at[depth]) depth--
      at[++depth] = indent
      cause[depth] = substr($0, indent + 3)
      causes++
    }
    /^Exception in thread "main" .*(Server returned HTTP response code: (408|429|5[0-9][0-9]) |SocketTimeoutException|Connection reset|Connection timed out|failed: timeout)/ { dropped = 1 }
    /^[ \t]*at org\.gradle\.wrapper\./ { wrapper = 1 }
    END {
      finish()
      exit !(reports ? refused && !other : dropped && wrapper)
    }
  ' "$1"
}

# Runs the command up to four times, with growing waits plus jitter (at most
# 374 s of waiting in all), showing each try's output. Returns the last try's
# exit code.
gradle_retry() { # <command...>
  local waits log status try wait
  # The variable is for the test (test/gradle-retry.test.sh).
  read -ra waits <<<"${YAP_TEST_GRADLE_RETRY_WAITS:-30 90 180}"
  log="$(mktemp)"
  for ((try = 1; ; try++)); do
    status=0
    "$@" 2>&1 | tee "$log" || status=${PIPESTATUS[0]}
    if ((status == 0 || try > ${#waits[@]})) || ! gradle_download_refused "$log"; then
      break
    fi
    wait=${waits[try - 1]}
    wait=$((wait + RANDOM % (wait / 4 + 1)))
    echo "gradle-retry: a download was refused or dropped; try $((try + 1)) of $((${#waits[@]} + 1)) in ${wait}s" >&2
    sleep "$wait"
  done
  rm -f "$log"
  return "$status"
}
