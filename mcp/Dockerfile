# syntax=docker/dockerfile:1.7
#
# Guardian MCP Server -- NestJS Streamable HTTP bridge for AI agents and
# automation tools using Guardian service accounts.
#
# Runs exclusively on `guardian-edge` with zero database, seal-key, or signing
# access: every tool call forwards the caller's service-account Bearer JWT
# (or exchanges HTTP Basic client credentials with Keycloak internally) to
# `http://api:3001`, where RolesGuard and RealmAccessService enforce all
# capability scopes and realm limits.

ARG NODE_BASE=node:26-trixie-slim
ARG PNPM_VERSION=12.26.0

FROM ${NODE_BASE} AS deps
ARG PNPM_VERSION

USER root
RUN npm install -g "pnpm@${PNPM_VERSION}"

WORKDIR /srv/app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN --mount=type=cache,id=guardian-mcp-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

FROM deps AS build

WORKDIR /srv/app
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src/ ./src/

RUN pnpm run build
RUN pnpm prune --prod

FROM ${NODE_BASE} AS runtime

USER root
WORKDIR /srv/app

COPY --from=build --chown=node:node /srv/app/node_modules ./node_modules
COPY --from=build --chown=node:node /srv/app/dist         ./dist
COPY --from=build --chown=node:node /srv/app/package.json ./package.json

ENV NODE_ENV=production
ENV PORT=3002

USER node
EXPOSE 3002

HEALTHCHECK --interval=15s --start-interval=1s --timeout=5s --start-period=60s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3002)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "dist/main"]
