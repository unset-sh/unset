# did-method-plc's server (https://github.com/did-method-plc/did-method-plc), built from a full commit because it has
# no public image. Same commit as the local stack's plc (deploy/services/atproto/compose.yaml). The build below is
# packages/server/Dockerfile at that commit, with the source fetched here instead of copied from a checkout, and the
# runtime user numeric so it can be checked (scripts/dockerfiles.test.ts reads app Dockerfiles; this one follows suit).
# The base is the Docker library's node:24.22-alpine3.23 index digest, read 2026-12-09 from public.ecr.aws's mirror.

FROM node:24.22-alpine3.23@sha256:3946fb783fdce8a2812136ea694bc95c698c4f4096f3fd18568dc27a8ac389dc AS build

RUN npm install -g pnpm@11.11.0

# The git checkout is by full commit; without the .git directory the layer holds only the source.
ADD --keep-git-dir=false https://github.com/did-method-plc/did-method-plc.git#9137bfec3c34d5003e35d26cabb7bb172610f2d8 /src

WORKDIR /app
RUN cp /src/package.json /src/pnpm-lock.yaml /src/pnpm-workspace.yaml /src/.npmrc /src/tsconfig.json ./ \
  && cp -r /src/tsconfig ./tsconfig \
  && mkdir packages \
  && cp -r /src/packages/lib ./packages/lib \
  && cp -r /src/packages/server ./packages/server \
  && rm -rf /src

RUN pnpm install --frozen-lockfile
RUN pnpm run build
# Remove non-prod deps, hoisted so the runtime can resolve them. The layout change makes pnpm re-create node_modules,
# which it will not do without a TTY unless the purge confirmation is turned off.
RUN pnpm install --prod --shamefully-hoist --frozen-lockfile --prefer-offline \
  --config.confirm-modules-purge=false

FROM node:24.22-alpine3.23@sha256:3946fb783fdce8a2812136ea694bc95c698c4f4096f3fd18568dc27a8ac389dc

RUN apk add --no-cache dumb-init

# Avoid zombie processes, handle signal forwarding
ENTRYPOINT ["dumb-init", "--"]

WORKDIR /app/packages/server/service
COPY --from=build /app /app

EXPOSE 2582
ENV PORT=2582
ENV NODE_ENV=production

# The image's `node` user, numerically (uid and gid 1000).
USER 1000:1000
# Initialize OpenTelemetry before any application module resolves.
CMD ["node", "--enable-source-maps", "--import=@did-plc/server/telemetry", "index.js"]

LABEL org.opencontainers.image.source=https://github.com/unset-sh/unset
LABEL org.opencontainers.image.description="did-method-plc server for staging's community DIDs"
LABEL org.opencontainers.image.licenses=MIT
