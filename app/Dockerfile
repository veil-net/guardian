# syntax=docker/dockerfile:1.7
#
# Guardian Web -- Next.js backend-for-frontend.
#
# The BFF terminates the OIDC authorization-code + PKCE flow and holds the
# session in an httpOnly cookie. Tokens never reach client-side JavaScript,
# which is both a security property and a practical necessity: Next.js server
# components cannot read localStorage.
#
# NODE_BASE mirrors api/Dockerfile: stock Node by default, FIPS opt-in.

ARG NODE_BASE=node:24-trixie-slim
ARG PNPM_VERSION=12.14.0

# ---------------------------------------------------------------------------
# Stage 1: dependencies
# ---------------------------------------------------------------------------
FROM ${NODE_BASE} AS deps
ARG PNPM_VERSION

USER root
RUN npm install -g "pnpm@${PNPM_VERSION}"

WORKDIR /srv/app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ---------------------------------------------------------------------------
# Stage 2: build
# ---------------------------------------------------------------------------
FROM deps AS build

WORKDIR /srv/app
# Everything .dockerignore lets through -- a new source directory builds without
# anyone remembering to list it here, and the tests, reports and local env files
# stay out because the ignore file says so.
COPY . .

# Telemetry is disabled at build time as well as runtime. An air-gapped install
# must not attempt outbound connections even where they would fail harmlessly --
# the connection attempt itself is a finding.
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Next's standalone output: server.js and the dependencies it traces, with the
# static assets copied beside it by the build script. Nothing else is shipped.
RUN pnpm run build

# ---------------------------------------------------------------------------
# Stage 3: runtime
# ---------------------------------------------------------------------------
FROM ${NODE_BASE} AS runtime

WORKDIR /srv/app

COPY --from=build --chown=node:node /srv/app/.next/standalone ./

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

USER node
EXPOSE 3000

# Probed every second until it first passes (--start-interval, Docker 25 and
# later; older engines ignore it), then at the interval: whatever waits on this
# being healthy starts as soon as it is, not up to an interval later.
HEALTHCHECK --interval=15s --start-interval=1s --timeout=5s --start-period=40s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "server.js"]
