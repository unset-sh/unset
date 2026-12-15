# The indexer's image (src/main.ts): reads Tap's channel and writes members' public sh.unset records into appview, and
# serves no requests. Built from the repository root, so the workspace's one lockfile applies:
#   docker build -f apps/indexer/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file. Both stages use the official Bun 1.4.5 images
# (.bun-version), pinned by the same multi-arch index digests as apps/api/Dockerfile. No lifecycle script runs.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only the indexer's production tree is installed.
COPY apps/api/package.json apps/api/
COPY apps/chat/package.json apps/chat/
COPY apps/chat-door/package.json apps/chat-door/
COPY apps/image-worker/package.json apps/image-worker/
COPY apps/indexer/package.json apps/indexer/
COPY apps/personas/package.json apps/personas/
COPY packages/plugins/hello/package.json packages/plugins/hello/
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
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/indexer

# The lexicon code, generated from the schemas with the package's devDependencies (@atproto/lex, TypeScript) that the
# production tree above leaves out. Only src/gen/ moves on.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS lexicons
WORKDIR /app
COPY --from=deps /app /app
RUN bun install --frozen-lockfile --ignore-scripts --filter @unset-sh/lexicons
COPY packages/lexicons/lexicons.json packages/lexicons/tsconfig.types.json packages/lexicons/
COPY packages/lexicons/lexicons packages/lexicons/lexicons
COPY packages/lexicons/scripts/sort-exports.ts packages/lexicons/scripts/
COPY packages/lexicons/src packages/lexicons/src
RUN bun run --cwd packages/lexicons generate

FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
COPY --from=deps /app /app
# The config loader and log scrubber the entrypoint imports (@unset-sh/server-kit).
COPY packages/server-kit/src /app/packages/server-kit/src
# The lexicon code the records are read with, generated in the lexicons stage (@unset-sh/lexicons, linked into node_modules by the install).
COPY packages/lexicons/src /app/packages/lexicons/src
COPY --from=lexicons /app/packages/lexicons/src/gen /app/packages/lexicons/src/gen
WORKDIR /app/apps/indexer
# The sources; Dockerfile.dockerignore keeps the tests out.
COPY apps/indexer/src src
USER 65532:65532
# GET /health on the loopback probe (src/main.ts, PROBE_PORT, default 8081): the indexer serves no other request. Exec
# form, as there is no shell.
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PROBE_PORT ?? 8081}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun", "--no-env-file"]
CMD ["src/main.ts"]
