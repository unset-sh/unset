#!/usr/bin/env bash
# After a staging deploy, at the edge: staging.unset.sh sends exactly staging's HSTS (one day, subdomains, no preload),
# the PDS a one-day HSTS without preload, staging.unset.cc an HSTS without preload (its one-day value comes with the
# chat branch), and robots.txt refuses every crawler. Each failure is an ::error:: line and exits 1. An edge hiccup is
# retried every 10 s for up to a minute.
set -uo pipefail
pause="${EDGE_CHECK_PAUSE_S:-10}"
tries="${EDGE_CHECK_TRIES:-6}"
hsts="max-age=86400; includeSubDomains"
robots=$'User-agent: *\nDisallow: /'

header() { # <url> <lowercase name> -> the last value of that response header, or nothing
  curl -sS -m 10 -o /dev/null -D - "$1" 2>/dev/null | tr -d '\r' |
    awk -v name="$2" 'index(tolower($0), name ":") == 1 { value = substr($0, length(name) + 2); sub(/^[ \t]+/, "", value) } END { print value }'
}

check() {
  problems=()
  local url value body
  url=https://staging.unset.sh/
  value="$(header "$url" strict-transport-security)"
  [ "$value" = "$hsts" ] || problems+=("$url sends strict-transport-security '${value:-nothing}', not '$hsts'.")
  url=https://staging.unset.cc/
  value="$(header "$url" strict-transport-security)"
  if ! [[ "$value" =~ ^max-age=[0-9]+(;|$) ]] || [[ "${value,,}" == *preload* ]]; then
    problems+=("$url sends strict-transport-security '${value:-nothing}', not a max-age without preload.")
  fi
  url=https://staging.unset.ac/xrpc/_health
  value="$(header "$url" strict-transport-security)"
  if ! [[ "$value" =~ ^max-age=86400(;|$) ]] || [[ "${value,,}" == *preload* ]]; then
    problems+=("$url sends strict-transport-security '${value:-nothing}', not max-age=86400 without preload.")
  fi
  url=https://staging.unset.sh/robots.txt
  body="$(curl -fsS -m 10 "$url" 2>/dev/null)" || body=""
  [ "$body" = "$robots" ] || problems+=("$url is not exactly 'User-agent: *' and 'Disallow: /'.")
}

for attempt in $(seq 1 "$tries"); do
  check
  [ "${#problems[@]}" -eq 0 ] && break
  [ "$attempt" -lt "$tries" ] && sleep "$pause"
done
if [ "${#problems[@]}" -gt 0 ]; then
  for problem in "${problems[@]}"; do echo "::error::$problem"; done
  exit 1
fi
echo "Staging's edge sends HSTS without preload ('$hsts' on staging.unset.sh), and robots.txt refuses every crawler." >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
