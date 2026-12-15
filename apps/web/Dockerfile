# The web image: `bun server.ts` around SvelteKit's built handler (adapter-node's custom server). The build stage runs
# `vite build`, which bundles every dependency into build/ (they are all devDependencies, which adapter-node bundles;
# @sveltejs/adapter-node 6.0.2 README "Deploying"), so the runtime carries no node_modules: only build/, server.ts
# and the server sources server.ts imports, which Bun runs as TypeScript.
#
# Both stages use the official Bun 1.4.5 images (.bun-version), pinned by their multi-arch index digests, the same as
# backend's (https://hub.docker.com/r/oven/bun, tags 1.4.5-slim and 1.4.5-distroless, digests read 2026-11-27). The
# runtime stage is distroless (no shell, no package manager). scripts/image.test.ts holds every FROM to a digest.
#
# Built from the repository root, so the workspace's one lockfile applies:
#   docker build -f apps/web/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file, which BuildKit reads in place of the root's
# (docs.docker.com/build/concepts/context/#filename-and-location).
#
# Web's install needs no token: every @unset-sh package in its tree is a workspace package (brand, the server's App
# type), so nothing comes from GitHub Packages. A registry package added to web's tree later fails the install here
# for want of a token, rather than being fetched silently. The image carries no secret: deployment supplies each
# <KEY>_FILE at run time.

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only web's tree is installed.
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
# Exactly as locked, with no lifecycle scripts (bunfig.toml).
RUN bun install --frozen-lockfile --ignore-scripts --filter @unset-sh/web
WORKDIR /app/apps/web
COPY tsconfig.base.json /app/
COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/server.ts ./
COPY apps/web/static static
COPY apps/web/src src
# The shared audience policy has no server dependencies and is bundled into the editor.
COPY packages/authz/src/visibility.ts /app/packages/authz/src/visibility.ts
# @unset-sh/avatar is the workspace's packages/avatar, imported as source; its tests stay out.
COPY packages/avatar/src /app/packages/avatar/src
# @unset-sh/brand is the workspace's packages/brand: its build's inputs, then the dist/ its exports name, which the
# build bundles. Its devDependencies, the contract check among them, come with web's install.
COPY packages/brand/src /app/packages/brand/src
COPY packages/brand/scripts/build.mjs /app/packages/brand/scripts/
COPY packages/brand/scripts/lib /app/packages/brand/scripts/lib
COPY packages/brand/provenance/assets.json packages/brand/provenance/selection.md /app/packages/brand/provenance/
COPY packages/brand/docs/decisions/0001-contract-and-guide.md packages/brand/docs/decisions/0003-design-system-carry-back.md /app/packages/brand/docs/decisions/
COPY packages/brand/fonts /app/packages/brand/fonts
COPY packages/brand/icons /app/packages/brand/icons
COPY packages/brand/logo /app/packages/brand/logo
RUN bun /app/packages/brand/scripts/build.mjs
# @unset-sh/card-grid is the workspace's packages/card-grid: its sources, which the build bundles.
COPY packages/card-grid/src /app/packages/card-grid/src
# @unset-sh/picture-metadata strips a picture in the browser before upload: its sources, which the build bundles.
COPY packages/picture-metadata/src /app/packages/picture-metadata/src
# @unset-sh/lexicons/crop is the crop rule the API applies too: one dependency-free source file, which the build bundles.
COPY packages/lexicons/src/crop.ts /app/packages/lexicons/src/crop.ts
# @unset-sh/ui: the shadcn-svelte components and icons, packaged to the dist/ its exports name, which the build
# bundles; its tests stay out.
COPY packages/ui/src /app/packages/ui/src
COPY packages/ui/tsconfig.json /app/packages/ui/
RUN bun run --filter @unset-sh/ui build
# @unset-sh/server-kit: the config loader and log scrubber, bundled here and imported by server.ts at run time.
COPY packages/server-kit/src /app/packages/server-kit/src
RUN bun run build

FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
# Inside the container, accept the private network interface. Deployment restricts its network and published ports.
ENV LISTEN_HOST=0.0.0.0
WORKDIR /app
# package.json for its `imports` map (#kit/handler, #kit/manifest), which server.ts resolves to build/.
COPY bunfig.toml ./
COPY tsconfig.base.json /app/
COPY apps/web/package.json apps/web/tsconfig.json apps/web/server.ts ./
COPY --from=build /app/apps/web/build /app/build
# The sources server.ts imports at run time; Dockerfile.dockerignore keeps the tests out.
COPY apps/web/src/lib/errors /app/src/lib/errors
COPY apps/web/src/lib/server /app/src/lib/server
COPY apps/web/src/lib/seo.ts /app/src/lib/seo.ts
COPY apps/web/src/lib/image-library/picture-limit.ts /app/src/lib/image-library/picture-limit.ts
COPY apps/web/src/routes /app/src/routes
# The runtime has no install, so @unset-sh/server-kit sits where server.ts resolves the bare name.
COPY packages/server-kit/package.json /app/node_modules/@unset-sh/server-kit/
COPY packages/server-kit/src /app/node_modules/@unset-sh/server-kit/src
# The base runs as root; web does not need it.
USER 65532:65532
# GET /health on LISTEN_PORT, which skips the host check and the rate limit (src/lib/server/http/policy.ts). Exec form, as
# there is no shell.
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.LISTEN_PORT}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun", "--no-env-file"]
CMD ["server.ts"]
