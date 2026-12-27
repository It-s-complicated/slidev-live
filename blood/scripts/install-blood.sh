#!/bin/sh
# Install only into a new, private build directory.
set -eu
umask 077
export LC_ALL=C
dest=${1:?expected a new absolute toolchain directory}
case "$dest" in /*) ;; *) exit 2 ;; esac
version=0.0.24
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    arch=x86_64
    pin=e17a873659d8efbc8b772a50fdfda5d4caa34918f03d69b7bbc519028aceda94 ;;
  Linux-aarch64|Linux-arm64)
    arch=arm64
    pin=668b100fa33ad18a6ecd06977bf758c0c24eccdcdf2ea8f813d37d83c7f483d9 ;;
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
if ! actual=$(payload/blood --version 2>&1); then
  # 0.0.24 ships only a v3 compiler for x86. Emulate the compiler on older
  # builders, never the deployed server. Keep the adjacent std-store intact.
  case "$arch:$actual" in
    x86_64:*'CPU ISA level is lower than required'*)
      echo 'Blood requires x86-64-v3. Building a native baseline server via qemu-user.' >&2
      mv payload/blood payload/blood-v3
      cat > payload/blood <<'EOF'
#!/bin/sh
export BLOOD_CPU=generic
exec qemu-x86_64 -cpu max "$(dirname "$0")/blood-v3" "$@"
EOF
      chmod 700 payload/blood
      actual=$(payload/blood --version)
      ;;
    *) printf '%s\n' "$actual" >&2; exit 1 ;;
  esac
fi
case "$actual" in "blood $version"|"blood $version ("*")") ;; *) exit 1 ;; esac
printf '%s\n' "$actual"
test ! -e "$dest" && test ! -L "$dest" || exit 1
mv -T payload "$dest"
