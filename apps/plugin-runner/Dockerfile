# The plugin runner's image (src/main.ts). It has no dependency, so it is the Bun runtime and the sources. Built from
# the repository root: docker build -f apps/plugin-runner/Dockerfile .
FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
COPY apps/plugin-runner/src src
# Not root: the deployment adds the Docker socket's group (compose `group_add`) so this user can reach it.
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.LISTEN_PORT ?? 8080}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["bun"]
CMD ["src/main.ts"]
