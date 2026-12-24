# The Hello plugin: its manifest, backend and UI in one image, released apart from Core. Staging runs
# deploy/services/unset/plugin-store/publish.ts over /plugin to store it as a package by hash.
FROM oven/bun:1.5.0-distroless@sha256:68cb4fac8a13b70a8f4921ef471fef7978959debf5b7381210665a873b354df2
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="MIT"
USER 65534:65534
COPY packages/plugins/hello/manifest.json packages/plugins/hello/backend.js packages/plugins/hello/ui.html /plugin/
