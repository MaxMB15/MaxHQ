# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Installs the maxd that comes on stdin into versions/<build>/, after
# checking its sum, and points the stable symlink at it. $1 is the sum, $2
# the build and $3 the temporary name of the symlink. Setup runs it on Linux
# and on a Mac over SSH, and the .pkg for a Mac runs it there. It holds no
# single quote, so it fits in one.
set -eu
v="$HOME/.local/lib/maxhq/versions/$2"
mkdir -p "$v" "$HOME/.local/bin"
t="$v/maxd.part"
cat > "$t"
s=$(sha256sum "$t" 2>/dev/null || shasum -a 256 "$t")
s=${s%% *}
if [ "$s" != "$1" ]; then rm -f "$t"; echo "the upload does not match its sha256" >&2; exit 3; fi
chmod 755 "$t"
mv -f "$t" "$v/maxd"
ln -sfn "$v/maxd" "$HOME/.local/bin/$3"
mv -f "$HOME/.local/bin/$3" "$HOME/.local/bin/maxd"
