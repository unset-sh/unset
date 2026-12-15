# The server image: one image for both processes, the server (the default command, `bun src/main.ts`) and the
# one-shot migration (`bun src/libs/postgres/migrate-cli.ts`, which deployment runs as its own service with the
# migrator's credentials only). Bun runs the TypeScript sources directly, so there is no build step.
#
# Built from the repository root, so the workspace's one lockfile applies (Elysia's monorepo guidance,
# elysiajs.com/patterns/deploy, "Monorepo"):
#   docker build -f apps/api/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file, which BuildKit reads in place of the root's
# (docs.docker.com/build/concepts/context/#filename-and-location).
#
# Both stages use the official Bun 1.4.5 images (.bun-version), pinned by their multi-arch index digests
# (https://hub.docker.com/r/oven/bun, tags 1.4.5-slim and 1.4.5-distroless, digests read 2026-11-27). The install stage
# needs a shell; the runtime stage is distroless (no shell, no package manager). scripts/image.test.ts holds every
# FROM to a digest. The image carries no secret: deployment supplies each <KEY>_FILE at run time.

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only the server's production tree is installed, with no
# lifecycle scripts (bunfig.toml).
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
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/api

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

# @unset-sh/rendering exports its compiled dist/ (its package.json `exports`), which this stage builds from its sources
# with the package's own pinned TypeScript, a dev dependency the production tree above leaves out. Only dist/ moves on.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS rendering
WORKDIR /app
COPY --from=deps /app /app
RUN bun install --frozen-lockfile --ignore-scripts --filter @unset-sh/rendering
COPY tsconfig.base.json ./
COPY packages/rendering/tsconfig.json packages/rendering/tsconfig.build.json packages/rendering/
COPY packages/rendering/scripts/clean.ts packages/rendering/scripts/
COPY packages/rendering/src packages/rendering/src
RUN bun run --filter @unset-sh/rendering build
# Brand's dist/, which rendering reads at run time, built from its sources with brand's devDependencies from the install
# above.
COPY packages/brand/src /app/packages/brand/src
COPY packages/brand/scripts/build.mjs /app/packages/brand/scripts/
COPY packages/brand/scripts/lib /app/packages/brand/scripts/lib
COPY packages/brand/provenance/assets.json packages/brand/provenance/selection.md /app/packages/brand/provenance/
COPY docs/decisions/0005-brand-contract-and-guide.md docs/decisions/0007-brand-design-system-carry-back.md /app/docs/decisions/
COPY packages/brand/fonts /app/packages/brand/fonts
COPY packages/brand/icons /app/packages/brand/icons
COPY packages/brand/logo /app/packages/brand/logo
RUN bun /app/packages/brand/scripts/build.mjs

FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
COPY --from=deps /app /app
WORKDIR /app/apps/api
COPY tsconfig.base.json /app/
COPY apps/api/tsconfig.json ./
# The sources; Dockerfile.dockerignore keeps the tests and fakes out.
COPY apps/api/src src
# packages/authz, which the server imports through the workspace link: its sources, without their tests, and the
# model they were tested with.
COPY packages/authz/src /app/packages/authz/src
COPY packages/authz/model /app/packages/authz/model
# The card board's size limits the page save checks (@unset-sh/card-grid).
COPY packages/card-grid/src /app/packages/card-grid/src
# The config loader and log scrubber every entrypoint imports (@unset-sh/server-kit).
COPY packages/server-kit/src /app/packages/server-kit/src
# The app schema, Drizzle helpers and migrations (@unset-sh/db).
COPY packages/db/src /app/packages/db/src
COPY packages/db/migrations /app/packages/db/migrations
# The chat envelopes the API signs and checks (@unset-sh/chat-envelope), and seal for stored secrets (@unset-sh/seal).
COPY packages/chat-envelope/src /app/packages/chat-envelope/src
COPY packages/seal/src /app/packages/seal/src
# The lexicon code the domains import, generated in the lexicons stage (@unset-sh/lexicons, linked into node_modules by the install).
COPY packages/lexicons/src /app/packages/lexicons/src
COPY --from=lexicons /app/packages/lexicons/src/gen /app/packages/lexicons/src/gen
# The metadata check a picture reused from the library passes (@unset-sh/picture-metadata).
COPY packages/picture-metadata/src /app/packages/picture-metadata/src
# The plugin operation registry and manifest rules the API checks plugins against (@unset-sh/plugin-contract).
COPY packages/plugin-contract/index.ts packages/plugin-contract/generated.ts packages/plugin-contract/manifest.ts packages/plugin-contract/operations.ts packages/plugin-contract/settings.ts /app/packages/plugin-contract/
# The generated avatar the profile's first save draws (src/libs/avatar): @unset-sh/avatar's sources, and
# @unset-sh/rendering's build with the brand files it reads at run time (its colours, fonts and marks). The install
# above holds rendering's own dependencies, the Takumi renderer's native binary for this platform among them.
COPY packages/avatar/src /app/packages/avatar/src
COPY --from=rendering /app/packages/rendering/dist /app/packages/rendering/dist
COPY --from=rendering /app/packages/brand/dist /app/packages/brand/dist
COPY packages/brand/fonts /app/packages/brand/fonts
COPY packages/brand/logo /app/packages/brand/logo
# The base runs as root; no process needs it.
USER 65532:65532
EXPOSE 8080
# GET /health on the loopback probe (src/server/http/serve.ts `serveProbe`, PROBE_PORT, default 8081), which answers in
# plain HTTP while the API itself needs web's client certificate. Exec form, as there is no shell.
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PROBE_PORT ?? 8081}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun", "--no-env-file"]
CMD ["src/main.ts"]
