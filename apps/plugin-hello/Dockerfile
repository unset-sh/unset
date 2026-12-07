# The Hello plugin: its manifest, backend and UI in one image, released apart from Core. Core runs it by digest with no
# network, a read-only root and an unprivileged user (apps/plugin-runner/src/docker.ts).
FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
USER 65534:65534
COPY packages/plugin-sdk/run.js /core/run.js
COPY apps/plugin-hello/manifest.json apps/plugin-hello/backend.js apps/plugin-hello/ui.html /plugin/
