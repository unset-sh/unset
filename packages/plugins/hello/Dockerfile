# The Hello plugin: its manifest, backend and UI in one image, released apart from Core. Staging runs
# deploy/services/unset/plugin-store/publish.ts over /plugin to store it as a package by hash.
FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="MIT"
USER 65534:65534
COPY packages/plugins/hello/manifest.json packages/plugins/hello/backend.js packages/plugins/hello/ui.html /plugin/
