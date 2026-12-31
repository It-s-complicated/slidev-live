#!/bin/sh
# Install only into a new, private build directory.
set -eu
umask 077
export LC_ALL=C
dest=${1:?expected a new absolute toolchain directory}
case "$dest" in /*) ;; *) exit 2 ;; esac
version=0.0.28
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    arch=x86_64
    pin=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b ;;
  Linux-aarch64|Linux-arm64)
    arch=arm64
    pin=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce ;;
  *) echo 'Unsupported Blood toolchain platform' >&2; exit 1 ;;
esac
archive=blood-$version-linux-$arch.tar.gz
tmp=$(mktemp -d "${TMPDIR:-/var/tmp}/blood-install.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM HUP
cd "$tmp"
download() {
  curl -q --proto '=https' --tlsv1.2 -fsSL --retry 3 --connect-timeout 15 --max-time 180 \
    --max-filesize "$2" -o "$1" "https://github.com/anomalyco/blood/releases/download/v$version/$1"
}
download SHA256SUMS.txt 1048576
awk -v file="$archive" -v pin="$pin" '
  $2 == file { count++; if ($1 != pin || NF != 2) exit 1 }
  END { if (count != 1) exit 1 }
' SHA256SUMS.txt
download "$archive" 536870912
printf '%s  %s\n' "$pin" "$archive" | sha256sum -c -

# Inspect names and types separately. Never extract links, devices or FIFOs.
tar -tzf "$archive" > names
tar -tvzf "$archive" > entries
awk '/^\/|(^|\/)\.\.(\/|$)|\\/ { exit 1 }' names
awk '!/^[-d]/ { exit 1 }' entries
mkdir payload
tar -xzf "$archive" -C payload --no-same-owner --no-same-permissions
test -f payload/std-store/sysroot.k2
actual=$(payload/blood --version)
case "$actual" in "blood $version"|"blood $version ("*")") ;; *) exit 1 ;; esac
printf '%s\n' "$actual"
test ! -e "$dest" && test ! -L "$dest" || exit 1
mv -T payload "$dest"
