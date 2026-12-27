#!/bin/sh
set -eu
# A build server can be newer than the machine that runs the image.
export TMPDIR="${TMPDIR:-/var/tmp}" BLOOD_NO_VERDICT_CACHE=1 BLOOD_CPU=generic LC_ALL=C
tools=$(mktemp -d "$TMPDIR/live-build.XXXXXXXX")
trap 'rm -rf "$tools"' EXIT
trap 'exit 1' INT TERM HUP
version=$(sh blood/scripts/install-blood.sh "$tools/toolchain")
set -- "$tools/toolchain/blood"
if ! actual=$("$@" --version 2>"$tools/probe.log"); then
  # The pinned x86 compiler requires v3. Only the loader's ISA error is
  # recoverable. Use the native Clang executable for LLVM optimization.
  if [ "$(uname -m)" != x86_64 ] || ! grep -Fq 'CPU ISA level is lower than required' "$tools/probe.log"; then
    cat "$tools/probe.log" >&2
    exit 1
  fi
  echo 'Building a native baseline server with Blood under qemu-user and native Clang.' >&2
  set -- qemu-x86_64 -cpu max "$@"
  export BLOOD_RELEASE_CC=clang BLOOD_JOBS=3 BLOOD_THREADS=3
  actual=$("$@" --version)
else
  cat "$tools/probe.log" >&2
fi
case "$actual" in
  "blood $version"|"blood $version ("*")") printf '%s\n' "$actual" ;;
  *) echo "Unexpected Blood compiler version: $actual" >&2; exit 1 ;;
esac
cd blood
mkdir -p target
"$@" pkg fetch
"$@" build server.main -o target/live
