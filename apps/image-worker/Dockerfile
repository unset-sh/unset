# The image worker's image (src/main.ts): converts uploaded pictures for the API and holds nothing else. Built from
# the repository root, so the workspace's one lockfile applies:
#   docker build -f apps/image-worker/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file. Both stages use the official Bun 1.5.0 images
# (.bun-version), pinned by the same multi-arch index digests as apps/api/Dockerfile. sharp's prebuilt libvips for
# this platform (@img/sharp-*, linux-x64 where we deploy) comes with the install; no lifecycle script runs.
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only the worker's production tree is installed.
COPY apps/api/package.json apps/api/
COPY apps/chat/package.json apps/chat/
COPY apps/chat-door/package.json apps/chat-door/
COPY apps/image-worker/package.json apps/image-worker/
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
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/image-worker
# The C++ runtime libvips needs, taken from whichever Debian architecture directory this build has.
RUN mkdir /cxx && cp /usr/lib/*-linux-gnu/libstdc++.so.6 /usr/lib/*-linux-gnu/libgcc_s.so.1 /cxx/

FROM oven/bun:1.5.0-distroless@sha256:68cb4fac8a13b70a8f4921ef471fef7978959debf5b7381210665a873b354df2 AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
COPY --from=deps /app /app
# libvips is C++: the distroless base has glibc but not the C++ runtime, so its two libraries come from the install
# stage, the same Debian 13 release with the same glibc (2.41).
COPY --from=deps /cxx/ /usr/lib/
COPY packages/server-kit/src /app/packages/server-kit/src
WORKDIR /app/apps/image-worker
# The sources; Dockerfile.dockerignore keeps the tests out.
COPY apps/image-worker/src src
USER 65532:65532
EXPOSE 8090
# GET /health on the plain loopback probe (src/main.ts, PROBE_PORT, default 8091): the worker itself needs a client
# certificate.
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PROBE_PORT ?? 8091}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun", "--no-env-file"]
CMD ["src/main.ts"]
