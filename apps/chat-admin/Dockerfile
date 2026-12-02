# chat-admin's image (src/main.ts): the internal holder of the MAS admin credential. Built from the repository root, so
# the workspace's one lockfile applies:
#   docker build -f apps/chat-admin/Dockerfile .
# The context is limited by Dockerfile.dockerignore beside this file. Both stages use the official Bun 1.4.5 images
# (.bun-version), pinned by the same multi-arch index digests as apps/image-worker/Dockerfile.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Every workspace's manifest, so the frozen lockfile matches; only chat-admin's production tree is installed.
COPY apps/api/package.json apps/api/
COPY apps/chat/package.json apps/chat/
COPY apps/chat-admin/package.json apps/chat-admin/
COPY apps/chat-door/package.json apps/chat-door/
COPY apps/image-worker/package.json apps/image-worker/
COPY apps/web/package.json apps/web/
COPY packages/authz/package.json packages/authz/
COPY packages/avatar/package.json packages/avatar/
COPY packages/brand/package.json packages/brand/
COPY packages/card-grid/package.json packages/card-grid/
COPY packages/chat-envelope/package.json packages/chat-envelope/
COPY packages/db/package.json packages/db/
COPY packages/lexicons/package.json packages/lexicons/
COPY packages/picture-metadata/package.json packages/picture-metadata/
COPY packages/rendering/package.json packages/rendering/
COPY packages/seal/package.json packages/seal/
COPY packages/server-kit/package.json packages/server-kit/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/chat-admin
# The replay guard's folder (src/jti.ts, JTI_FILE): a named volume mounted over it takes this owner and mode.
RUN mkdir -p -m 0700 /stage/var/lib/chat-admin

FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a AS runtime
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
COPY --from=deps /app /app
COPY --from=deps --chown=65532:65532 /stage/ /
# The two workspace packages it imports, whose sources Bun runs directly.
COPY packages/chat-envelope/src /app/packages/chat-envelope/src
COPY packages/server-kit/src /app/packages/server-kit/src
WORKDIR /app/apps/chat-admin
# The sources; Dockerfile.dockerignore keeps the tests out.
COPY apps/chat-admin/src src
USER 65532:65532
EXPOSE 8090
# GET /health on the plain loopback probe (src/main.ts, PROBE_PORT, default 8091): the listener itself needs a client
# certificate.
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PROBE_PORT ?? 8091}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun"]
CMD ["src/main.ts"]
