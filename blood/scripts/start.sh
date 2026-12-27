#!/bin/sh
set -eu
cd blood
umask 077
if [ "${ADHOC_USERS:-0}" = 1 ] && [ -n "${TRUST_PROXY_HEADER:-}" ]; then
  echo 'ADHOC_USERS=1 and TRUST_PROXY_HEADER are mutually exclusive' >&2
  exit 2
fi
# Blood gives the Slidev subprocesses a minimal environment. Resolve the Mise
# shim here so their PATH works without any Mise configuration variables.
node_dir=$(node -p 'require("node:path").dirname(process.execPath)')
export PATH="$node_dir:$PATH"
export TMPDIR="${TMPDIR:-/var/tmp}"
DATA_DIR=${DATA_DIR:-/data/authority}
ARTIFACTS_DIR=${ARTIFACTS_DIR:-/data/artifacts}
mkdir -p -- "$DATA_DIR" "$ARTIFACTS_DIR"
export PREVIEW_PORT_START="${PREVIEW_PORT_START:-3100}" PREVIEW_PORT_END="${PREVIEW_PORT_END:-3119}"
set -- --listen "${LISTEN:-0.0.0.0:${PORT:-3040}}" --data-dir "$DATA_DIR" --artifacts-dir "$ARTIFACTS_DIR" \
  --preview-port-start "$PREVIEW_PORT_START" --preview-port-end "$PREVIEW_PORT_END" \
  --default-deck "${DEFAULT_DECK:-welcome}"
if [ -n "${WORKSPACE_DIR:-}" ]; then set -- "$@" --workspace-dir "$WORKSPACE_DIR"; fi
if [ -n "${TRUST_PROXY_HEADER:-}" ]; then set -- "$@" --trust-proxy-header "$TRUST_PROXY_HEADER"; fi
if [ "${ADHOC_USERS:-0}" = 1 ]; then set -- "$@" --allow-adhoc-users; fi
# Blood reads PUBLIC_ORIGIN and PREVIEW_URL_TEMPLATE directly from the environment.
if [ "${PUBLIC_VIEWERS:-0}" = 1 ]; then set -- "$@" --public-viewers; fi
if [ "${NO_PREVIEW:-0}" = 1 ]; then
  set -- "$@" --no-preview
elif [ -n "${PREVIEW_PROXY_LISTEN:-}${PREVIEW_PROXY_PORT:-}" ]; then
  export PREVIEW_PROXY_LISTEN="${PREVIEW_PROXY_LISTEN:-0.0.0.0:$PREVIEW_PROXY_PORT}"
  export PREVIEW_BASE_PREFIX_PORT=1
  if [ -z "${PREVIEW_URL_TEMPLATE:-}" ]; then
    case "$PREVIEW_PROXY_LISTEN" in
      127.0.0.1:*) export PREVIEW_URL_TEMPLATE="http://$PREVIEW_PROXY_LISTEN/{port}/{slide}" ;;
      *) echo 'Set PREVIEW_URL_TEMPLATE for the public preview origin' >&2; exit 2 ;;
    esac
  fi
  # The supervisor validates the full template and derives PREVIEW_ORIGIN before spawning either service.
  exec node scripts/supervise.mjs "$@"
elif [ "${PREVIEW_BASE_PREFIX_PORT:-0}" = 1 ] && [ -z "${PREVIEW_URL_TEMPLATE:-}" ]; then
  export PREVIEW_URL_TEMPLATE='http://127.0.0.1:{port}/{port}/{slide}'
fi
if [ "${RESOURCE_LOG_SECONDS:-0}" != 0 ]; then
  echo 'Resource logging requires the supervised preview proxy.' >&2
fi
exec target/live "$@"
