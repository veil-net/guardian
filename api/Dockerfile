# syntax=docker/dockerfile:1.7
#
# Guardian API -- NestJS OIDC resource server.
#
# The API's cryptographic surface is small by design: TLS, JWT signature
# verification against Keycloak's JWKS, and -- only under the guardian profile --
# NATS connection authentication. It holds no passwords and stores no keys;
# Keycloak owns all of that. Keeping the surface that small is what makes the
# FIPS story auditable rather than sprawling. See docs/fips.md.
#
# NODE_BASE defaults to the stock Node image, so this builds on any host without
# first compiling one. FIPS is opt-in -- setup.sh checks the base when NODE_BASE
# names it, and it can be passed here directly:
#   docker compose build --build-arg NODE_BASE=guardian/node-fips:24.19.0 api

ARG NODE_BASE=node:24-bookworm-slim
ARG PNPM_VERSION=11.21.0

# ---------------------------------------------------------------------------
# Stage 1: dependencies
# ---------------------------------------------------------------------------
FROM ${NODE_BASE} AS deps
ARG PNPM_VERSION

USER root
RUN npm install -g "pnpm@${PNPM_VERSION}"

WORKDIR /srv/app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# --frozen-lockfile fails rather than silently resolving a different tree. In an
# accredited build the lockfile is the manifest the SBOM is generated from; a
# build that can drift from it is not reproducible.
RUN pnpm install --frozen-lockfile

# ---------------------------------------------------------------------------
# Stage 2: build
# ---------------------------------------------------------------------------
FROM deps AS build

WORKDIR /srv/app
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src/ ./src/
COPY drizzle/ ./drizzle/

RUN pnpm run build

# Drop dev dependencies from the tree that will be copied forward.
RUN pnpm prune --prod

# ---------------------------------------------------------------------------
# Stage 3: runtime
# ---------------------------------------------------------------------------
FROM ${NODE_BASE} AS runtime

WORKDIR /srv/app

COPY --from=build --chown=node:node /srv/app/node_modules ./node_modules
COPY --from=build --chown=node:node /srv/app/dist         ./dist
COPY --from=build --chown=node:node /srv/app/package.json ./package.json
# The committed migration SQL. Applied at boot, so an image without it starts,
# migrates nothing, and fails on the first query -- which is why the API checks
# the folder exists rather than trusting this line to have been kept.
COPY --from=build --chown=node:node /srv/app/drizzle      ./drizzle

ENV NODE_ENV=production
ENV PORT=3001

USER node
EXPOSE 3001

# Node's own fetch is used rather than adding curl -- the runtime image has no
# shell utilities to keep the attack surface minimal.
#
# Probes /health/ready, not /health. Compose gates dependents on this via
# `condition: service_healthy`, and a liveness probe would report healthy while
# the database or JWKS endpoint was still unreachable, letting dependents start
# against an API that cannot serve a single authenticated request.
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "dist/main"]
