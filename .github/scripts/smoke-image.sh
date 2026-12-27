#!/usr/bin/env bash
set -euo pipefail

# Both origins must be known before startup. Hold both sockets to get distinct ports.
ports=$(python3 - <<'PY'
import socket

with socket.socket() as editor, socket.socket() as proxy:
    editor.bind(("127.0.0.1", 0))
    proxy.bind(("127.0.0.1", 0))
    print(editor.getsockname()[1], proxy.getsockname()[1])
PY
)
read -r editor_port proxy_port <<< "$ports"
editor=http://127.0.0.1:$editor_port
proxy=http://127.0.0.1:$proxy_port

body=$(mktemp "${TMPDIR:-/var/tmp}/slidev-smoke.XXXXXXXX")
name=${body##*/}
cleanup() {
  if (( $? != 0 )); then docker logs "$name" >&2 || true; fi
  rm -f "$body"
  docker rm -fv "$name" >/dev/null
}
trap cleanup EXIT

docker run -d --name "$name" --platform linux/amd64 \
  -p "127.0.0.1:$editor_port:3040" -p "127.0.0.1:$proxy_port:3041" \
  -v /data/authority -v /data/artifacts \
  -e PREVIEW_PORT_END=3100 -e WORKSPACE_DIR=/tmp/slides-work \
  -e ADHOC_USERS=1 -e PUBLIC_ORIGIN="$editor" -e PREVIEW_PROXY_PORT=3041 \
  -e PREVIEW_URL_TEMPLATE="$proxy/{port}/{slide}" "${1:?expected image tag}" >/dev/null

request() {
  curl -fsS --max-time 10 "$@"
}

wait_for_editor() {
  request --retry 10 --retry-all-errors --retry-delay 1 "$editor/healthz" | jq -e '. == {"ok":true}' >/dev/null
}

wait_for_preview() {
  local snapshot
  for _ in {1..60}; do
    snapshot=$(request -H "$auth" "$editor/api/p/$1/snapshot")
    if jq -e '.preview.preview_state == "Ready"' <<< "$snapshot" >/dev/null; then
      [[ $(jq -r '.preview.url' <<< "$snapshot") == "$proxy/3100/$1/{slide}" ]]
      request -H 'Accept: text/html' -o "$body" "$proxy/3100/$1/1"
      grep -q 'property="slidev:version"' "$body"
      return
    fi
    sleep 1
  done
  echo "Slidev preview timed out for $1" >&2
  exit 1
}

stop_editor() {
  docker stop --time 25 "$name" >/dev/null
  local exit_code
  exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$name")
  if [[ $exit_code != 0 ]]; then
    echo "SIGTERM shutdown failed with exit code $exit_code" >&2
    exit 1
  fi
}

welcome_caches() {
  docker exec "$name" node -e 'console.log(require("node:fs").readdirSync("/tmp/slides-work/welcome/node_modules")
    .filter(name => name.startsWith(".live-vite-")).length)'
}

wait_for_editor
request "$editor/api/users" | jq -e '.mode == "adhoc"' >/dev/null
session=$(request -H "Origin: $editor" --json '{"name":"Fabian"}' "$editor/api/sessions")
token=$(jq -er 'select(.owner == "Fabian") | .token' <<< "$session")
request "$editor/p/welcome" | grep 'data-deck="welcome"' >/dev/null
echo 'Health, users, session and welcome editor passed'

# Like a first editor visit, create the deck and watch its preview status.
auth="Authorization: Bearer $token"
request -H "$auth" -H "Origin: $editor" --json '{"id":"welcome","title":"Welcome","op_id":"smoke"}' \
  "$editor/api/decks" >/dev/null
wait_for_preview welcome
[[ $(welcome_caches) == 1 ]]
request -H "$auth" -H "Origin: $editor" --json '{"id":"standby","title":"Standby","op_id":"create-second"}' \
  "$editor/api/decks" >/dev/null
request -H "$auth" "$editor/api/p/standby/snapshot" | jq -e '.preview.preview_state == "Waiting"' >/dev/null
echo 'Full preview pool reports waiting'

# The same workspace survives a restart. Recover the second deck into the
# only preview slot and check the first link can no longer resolve to it.
stop_editor
docker start "$name" >/dev/null
wait_for_editor
[[ $(welcome_caches) == 0 ]]
session=$(request -H "Origin: $editor" --json '{}' "$editor/api/sessions")
token=$(jq -er '.token' <<< "$session")
auth="Authorization: Bearer $token"
wait_for_preview standby
status=$(curl -sS --max-time 10 -H 'Accept: text/html' -o "$body" -w '%{http_code}' "$proxy/3100/welcome/1")
[[ $status == 404 ]]
echo 'Recovered second deck, reclaimed preview cache and rejected the old URL'
stop_editor
echo 'SIGTERM shutdown passed'
