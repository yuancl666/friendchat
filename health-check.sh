#!/usr/bin/env bash
# Friendchat silent health check: exit 0 = healthy (say nothing), non-zero = alert maintainer.
# Checks only what is verifiable from here: pages.dev availability + page integrity.
# Relay websocket reachability is NOT checked (egress proxy blocks it; would false-alarm).
set -u
URL="https://friendchat-app.pages.dev/"
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
code=$(curl -sL --max-time 20 -o "$tmp" -w '%{http_code}' "$URL") || { echo "FAIL: curl error reaching $URL"; exit 1; }
[ "$code" = "200" ] || { echo "FAIL: HTTP $code from $URL"; exit 1; }
size=$(wc -c < "$tmp")
[ "$size" -gt 100000 ] || { echo "FAIL: page suspiciously small (${size} bytes)"; exit 1; }
grep -q '<title>Friendchat</title>' "$tmp" || { echo "FAIL: title marker missing (wrong page served?)"; exit 1; }
grep -q 'wss://' "$tmp" || { echo "FAIL: relay config missing from page"; exit 1; }
echo "OK: HTTP 200, ${size} bytes, title + relay config present"
