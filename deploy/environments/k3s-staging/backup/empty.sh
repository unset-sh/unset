#!/bin/sh
# Stops a restore on a volume that already holds something: it would mix two moments (restore.yaml).
set -eu
held=$(find /volume -mindepth 1 -maxdepth 1 ! -name lost+found)
[ -z "$held" ] || { echo "The volume is not empty; nothing was restored" >&2; exit 1; }
