# Egre in one container: the API, which also serves the built web app at /
# (docs/deploy.md). Node 24 runs the TypeScript sources as they are.
#
# Behind a proxy that re-signs TLS, pass its CA as a build secret:
#   docker build --secret id=ca,src=/path/to/ca.pem --build-arg HTTPS_PROXY=... .
# Without the secret, the steps that download warn once and go on.

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# The pnpm of package.json's packageManager.
RUN --mount=type=secret,id=ca NODE_EXTRA_CA_CERTS=/run/secrets/ca \
    sh -c 'corepack enable && corepack prepare pnpm@10.28.0 --activate' 
WORKDIR /app

# Every workspace manifest, so pnpm can install from the lockfile alone.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/authz/package.json packages/authz/
COPY packages/commands/package.json packages/commands/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY modules/accounting/package.json modules/accounting/
COPY spec/package.json spec/

# The web app, built to apps/web/dist.
FROM manifests AS web
# The store is a build cache, not part of the image.
RUN --mount=type=secret,id=ca --mount=type=cache,id=pnpm-store,target=/pnpm/store NODE_EXTRA_CA_CERTS=/run/secrets/ca \
    pnpm install --frozen-lockfile --ignore-scripts --filter @egre/web
COPY apps/web apps/web
RUN pnpm --filter @egre/web build

# The API with its production dependencies only, and the web build.
FROM manifests AS app
ENV NODE_ENV=production
# The store is a build cache, not part of the image.
RUN --mount=type=secret,id=ca --mount=type=cache,id=pnpm-store,target=/pnpm/store NODE_EXTRA_CA_CERTS=/run/secrets/ca \
    pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@egre/api..."
COPY fga.mod ./
COPY packages packages
COPY modules modules
COPY apps/api apps/api
COPY --from=web /app/apps/web/dist apps/web/dist
USER node
ENV PORT=3000
EXPOSE 3000
# Migrates, then serves until SIGTERM (D56).
CMD ["node", "apps/api/src/main.ts"]
