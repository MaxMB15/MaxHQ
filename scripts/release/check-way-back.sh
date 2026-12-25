#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Checks that a device gets back to the maxd it had when an update fails:
#
#   scripts/release/check-way-back.sh <released maxd> <new maxd>
#
# The released maxd starts on an empty data folder, the new one on what that
# left, and then the released one again, as after a failed update. Each has to
# serve and keep serving. They run with a home, data and socket of their own.
# On a Mac a sandbox also keeps them from the network, from starting or
# stopping other programs and from writing elsewhere, since your own maxd
# may be running.
set -eu

if [ $# -ne 2 ]; then
  sed -n 's/^# \{0,1\}//;6,8p' "$0" >&2
  exit 2
fi
older=$1
newer=$2
# A socket's path has to be short.
dir=$(cd "$(mktemp -d /tmp/way-back.XXXXXX)" && pwd -P)
pid=
trap 'if [ -n "$pid" ]; then kill -KILL "$pid" 2>/dev/null || :; fi; rm -rf "$dir"' EXIT
mkdir "$dir/home" "$dir/data"
cp "$older" "$dir/older"
cp "$newer" "$dir/newer"

if command -v sandbox-exec >/dev/null; then
  cat >"$dir/rules" <<RULES
(version 1)
(allow default)
(deny network*)
(allow network* (remote unix) (local unix))
(allow network-bind network-inbound (local ip "localhost:*"))
(deny file-write*)
(allow file-write* (subpath "$dir") (literal "/dev/null"))
(deny process-exec)
(allow process-exec (literal "$dir/older") (literal "$dir/newer"))
(deny signal)
(allow signal (target self))
RULES
  cage="sandbox-exec -f $dir/rules"
else
  cage=
fi

# Runs a maxd until it has served for 10 seconds, then stops it.
serves() {
  log="$dir/$2.log"
  (
    cd "$dir"
    # shellcheck disable=SC2086
    exec env -i HOME="$dir/home" PATH=/usr/bin:/bin MAXD_DATA="$dir/data" \
      MAXD_SOCKET="$dir/maxd.sock" $cage "$dir/$1" run
  ) >"$log" 2>&1 &
  pid=$!
  waited=0
  until grep -q ' serving' "$log"; do
    if ! kill -0 "$pid" 2>/dev/null || [ "$waited" -ge 120 ]; then
      echo "$3 didn't start:" >&2
      tail -n 20 "$log" >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  sleep 10
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "$3 stopped by itself:" >&2
    tail -n 20 "$log" >&2
    exit 1
  fi
  kill -TERM "$pid"
  wait "$pid" 2>/dev/null || :
  pid=
  echo "$3 serves"
}

serves older 1 "The released maxd on an empty folder"
serves newer 2 "The new maxd on its database"
serves older 3 "The released maxd on the database after that"
