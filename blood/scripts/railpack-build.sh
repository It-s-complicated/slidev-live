#!/bin/sh
set -eu
export TMPDIR="${TMPDIR:-/var/tmp}" BLOOD_NO_VERDICT_CACHE=1
tools=$(mktemp -d "$TMPDIR/live-build.XXXXXXXX")
trap 'rm -rf "$tools"' EXIT
trap 'exit 1' INT TERM HUP
sh blood/scripts/install-blood.sh "$tools/toolchain"
export PATH="$tools/toolchain:$PATH"
cd blood
mkdir -p target
blood pkg fetch
blood build server.main -o target/live
