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
  -e ADHOC_USERS=1 -e PUBLIC_ORIGIN="$editor" -e PREVIEW_PROXY_PORT=3041 \
  -e PREVIEW_URL_TEMPLATE="$proxy/{port}/{slide}" "${1:?expected image tag}" >/dev/null

request() {
  curl -fsS --max-time 10 "$@"
}

status=$(request --retry 10 --retry-all-errors --retry-delay 1 -o "$body" -w '%{http_code}' "$editor/healthz")
[[ $status == 200 ]]
jq -e '. == {"ok":true}' "$body" >/dev/null
request "$editor/api/users" | jq -e '.mode == "adhoc"' >/dev/null
session=$(request -H "Origin: $editor" --json '{"name":"Fabian"}' "$editor/api/sessions")
token=$(jq -er 'select(.owner == "Fabian") | .token' <<< "$session")
request "$editor/p/welcome" | grep 'data-deck="welcome"' >/dev/null
echo 'Health, users, session and welcome editor passed'

# Like a first editor visit, create the deck and watch its preview status.
auth="Authorization: Bearer $token"
request -H "$auth" -H "Origin: $editor" --json '{"id":"welcome","title":"Welcome","op_id":"smoke"}' \
  "$editor/api/decks" >/dev/null
for attempt in {1..60}; do
  snapshot=$(request -H "$auth" "$editor/api/p/welcome/snapshot")
  if jq -e '.preview.preview_state == "Ready"' <<< "$snapshot" >/dev/null; then break; fi
  if (( attempt == 60 )); then echo 'Slidev preview timed out' >&2; exit 1; fi
  sleep 1
done
url=$(jq -r '.preview.url' <<< "$snapshot")
[[ $url == "$proxy/3100/welcome/{slide}" ]]
status=$(request -H 'Accept: text/html' -o "$body" -w '%{http_code}' "$proxy/3100/welcome/1")
[[ $status == 200 ]]
grep -q 'property="slidev:version"' "$body"
status=$(curl -sS --max-time 10 -H 'Accept: text/html' -o "$body" -w '%{http_code}' "$proxy/3100/previous-deck/1")
[[ $status == 404 ]]
echo 'Slidev preview returned HTTP 200 and rejected the previous deck through the proxy'

docker stop --time 25 "$name" >/dev/null
exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$name")
if [[ $exit_code != 0 ]]; then
  echo "SIGTERM shutdown failed with exit code $exit_code" >&2
  exit 1
fi
echo 'SIGTERM shutdown passed'
