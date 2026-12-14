# One simulated tester's image (src/main.ts): Bun serving /mcp and /health, and the Chromium that Playwright drives.
# Built from the repository root, so the workspace's one lockfile applies:
#   docker build -f apps/personas/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file. Both stages use the official Bun 1.4.5 image
# (.bun-version), pinned by the same multi-arch index digest as apps/image-worker/Dockerfile. The browser is the build
# Playwright pins for the locked @playwright/test version, downloaded by its own CLI; its system libraries come from
# the CLI's `install-deps`, which asks Debian's apt for exactly the packages that build needs.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only the tester's production tree is installed.
COPY apps/api/package.json apps/api/
COPY apps/chat/package.json apps/chat/
COPY apps/chat-door/package.json apps/chat-door/
COPY apps/image-worker/package.json apps/image-worker/
COPY apps/indexer/package.json apps/indexer/
COPY apps/personas/package.json apps/personas/
COPY apps/plugin-hello/package.json apps/plugin-hello/
COPY apps/plugin-runner/package.json apps/plugin-runner/
COPY apps/web/package.json apps/web/
COPY packages/authz/package.json packages/authz/
COPY packages/avatar/package.json packages/avatar/
COPY packages/brand/package.json packages/brand/
COPY packages/card-grid/package.json packages/card-grid/
COPY packages/chat-envelope/package.json packages/chat-envelope/
COPY packages/db/package.json packages/db/
COPY packages/lex/package.json packages/lex/
COPY packages/picture-metadata/package.json packages/picture-metadata/
COPY packages/plugin-contract/package.json packages/plugin-contract/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/rendering/package.json packages/rendering/
COPY packages/seal/package.json packages/seal/
COPY packages/server-kit/package.json packages/server-kit/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/personas
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN cd apps/personas && bun x playwright install chromium

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=deps /app /app
COPY --from=deps /ms-playwright /ms-playwright
# Chromium's shared libraries and fonts, for the revision Playwright installed above (the CLI checks apt's package
# lists first, and the base image ships none).
RUN apt-get update \
    && cd /app/apps/personas \
    && bun x playwright install-deps chromium \
    && rm -rf /var/lib/apt/lists/*
COPY packages/server-kit/src /app/packages/server-kit/src
WORKDIR /app/apps/personas
# The sources; Dockerfile.dockerignore keeps the tests out. The state directory is the one place the tester writes: a
# volume mounted there starts with this owner (a named volume copies it from the image's empty directory).
COPY apps/personas/src src
RUN mkdir -p /var/lib/personas && chown 65532:65532 /var/lib/personas
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.LISTEN_PORT ?? 8080}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun"]
CMD ["src/main.ts"]
