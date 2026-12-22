#!/bin/sh
# runc for the builder, without the two calls that the default seccomp profile refuses: a session keyring for each build
# step, which none needs, and pivot_root, in whose place runc moves the root and changes into it. That parts a step less
# strictly from BuildKit. Both are of the same commit and the same short-lived pod, whose own limits hold them.
for argument; do
  shift
  set -- "$@" "$argument"
  if [ "$argument" = run ]; then set -- "$@" --no-new-keyring --no-pivot; fi
done
exec buildkit-runc "$@"
