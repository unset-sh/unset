# The plugin runner's image (src/main.ts). It has no dependency, so it is the Bun runtime and the sources. Built from
# the repository root: docker build -f apps/plugin-runner/Dockerfile .
FROM oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
COPY apps/plugin-runner/src src
EXPOSE 8080
ENTRYPOINT ["bun"]
CMD ["src/main.ts"]
