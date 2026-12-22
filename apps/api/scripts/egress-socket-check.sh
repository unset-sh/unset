#!/bin/sh
# Runs test-socket.ts on Linux, in the Bun image our services are built on. Needs Docker and an installed checkout.
# The first container (the base of staging's PLC image, for its `ip`) owns a network with nothing but loopback, and puts the
# check's public addresses on it; the second runs the check inside that network. Both are removed at the end.
#   apps/api/scripts/egress-socket-check.sh
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
bun=oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
alpine=node:24.22-alpine3.23@sha256:3946fb783fdce8a2812136ea694bc95c698c4f4096f3fd18568dc27a8ac389dc
name="${CHECK_PREFIX:-egress-socket}-$$"
resolv=$(mktemp)
trap 'docker rm -f "$name-net" >/dev/null 2>&1 || true; rm -f "$resolv"' EXIT
echo "nameserver 127.0.0.1" >"$resolv"
chmod 644 "$resolv"

docker run -d --name "$name-net" --network none --cap-add NET_ADMIN --sysctl net.ipv6.conf.all.disable_ipv6=0 \
  --sysctl net.ipv6.conf.lo.disable_ipv6=0 --entrypoint sleep "$alpine" 600 >/dev/null
for address in 93.184.215.14/32 93.184.215.15/32; do
  docker exec "$name-net" ip addr add "$address" dev lo
done
for address in 2606:2800:21f:cb07:6820:80da:af6b:8b2c 2606:2800:21f:cb07:6820:80da:af6b:8b2d 64:ff9b::5db8:d70e; do
  docker exec "$name-net" ip -6 addr add "$address/128" dev lo
done
docker run --rm --name "$name-bun" --network "container:$name-net" -v "$resolv:/etc/resolv.conf:ro" \
  -v "$root:/app:ro" -w /app "$bun" \
  bun test ./apps/api/src/libs/egress/test-socket.ts
