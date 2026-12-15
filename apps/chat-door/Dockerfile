# The chat door's image (src/main.ts): unset.cc's public door. Built from the repository root, so the workspace's one
# lockfile applies:
#   docker build -f apps/chat-door/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file. Both stages use the official Bun 1.4.5 images
# (.bun-version), pinned by the same multi-arch index digests as apps/api/Dockerfile.
# The chat page (apps/chat) is built in its own stage, and only its dist/ reaches the image (src/page.ts reads it).
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only the door's production tree is installed.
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
COPY packages/lexicons/package.json packages/lexicons/
COPY packages/picture-metadata/package.json packages/picture-metadata/
COPY packages/plugin-contract/package.json packages/plugin-contract/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/rendering/package.json packages/rendering/
COPY packages/seal/package.json packages/seal/
COPY packages/server-kit/package.json packages/server-kit/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/chat-door

# The page's build: its full tree (Vite and its plugins are dev dependencies), brand's styles built from its sources,
# its fonts and icons, and
# @unset-sh/ui's components, packaged to the dist/ its exports name.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS page
WORKDIR /app
COPY --from=deps /app/package.json /app/bun.lock /app/bunfig.toml ./
COPY --from=deps /app/apps apps
COPY --from=deps /app/packages packages
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && bun install --frozen-lockfile --ignore-scripts --filter @unset-sh/chat
COPY packages/brand/src /app/packages/brand/src
COPY packages/brand/scripts/build.mjs /app/packages/brand/scripts/
COPY packages/brand/scripts/lib /app/packages/brand/scripts/lib
COPY packages/brand/provenance/assets.json packages/brand/provenance/selection.md /app/packages/brand/provenance/
COPY packages/brand/docs/decisions/0001-contract-and-guide.md packages/brand/docs/decisions/0003-design-system-carry-back.md /app/packages/brand/docs/decisions/
COPY packages/brand/fonts /app/packages/brand/fonts
COPY packages/brand/icons /app/packages/brand/icons
COPY packages/brand/logo /app/packages/brand/logo
RUN bun /app/packages/brand/scripts/build.mjs
COPY packages/ui/src packages/ui/src
COPY packages/ui/tsconfig.json packages/ui/
COPY packages/picture-metadata/src packages/picture-metadata/src
RUN bun run --filter @unset-sh/ui build
COPY apps/chat/index.html apps/chat/vite.config.ts apps/chat/
COPY apps/chat/src apps/chat/src
WORKDIR /app/apps/chat
RUN bun run build
WORKDIR /app

FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
COPY --from=deps /app /app
# The workspace packages it imports, whose sources Bun runs directly.
COPY packages/chat-envelope/src /app/packages/chat-envelope/src
COPY packages/seal/src /app/packages/seal/src
COPY packages/server-kit/src /app/packages/server-kit/src
WORKDIR /app/apps/chat-door
# The sources; Dockerfile.dockerignore keeps the tests out.
COPY apps/chat-door/src src
COPY --from=page /app/apps/chat/dist /app/apps/chat/dist
USER 65532:65532
EXPOSE 8080 8090
# GET /health on the plain loopback probe (src/main.ts, PROBE_PORT, default 8092).
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PROBE_PORT ?? 8092}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun", "--no-env-file"]
CMD ["src/main.ts"]
