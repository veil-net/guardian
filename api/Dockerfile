# syntax=docker/dockerfile:1.7
#
# Guardian API -- NestJS OIDC resource server.
#
# The API's own cryptographic surface is small by design: TLS, JWT signature
# verification against Keycloak's JWKS, and AES-256-GCM sealing of the few
# secrets it holds at rest. It hashes no passwords and stores no user
# credentials; Keycloak owns all of that.
#
# What is not small is the daemon it supervises. anchord signs realm and anchor
# credentials with ML-DSA, in Go, outside the validated OpenSSL this image links
# Node against. That is the largest exception in the register and it is stated
# rather than buried: see docs/fips.md and docs/compliance.md.
#
# NODE_BASE defaults to the stock Node image, so this builds on any host without
# first compiling one. FIPS is opt-in -- setup.sh checks the base when NODE_BASE
# names it, and it can be passed here directly:
#   docker compose build --build-arg NODE_BASE=guardian/node-fips:24.22.0 api

ARG NODE_BASE=node:24-trixie-slim
ARG PNPM_VERSION=12.14.0

# ---------------------------------------------------------------------------
# Stage 0: the anchor binaries, which are GIVEN
#
# Copied in, never built. `make release` in the anchor repository produces them
# -- garbled, and with the genesis realm compiled into anchord -- and they are
# dropped into ./bin before this builds.
#
#   anchord      what this API supervises. Pinned to one genesis, so it refuses
#                to run an anchor from another tree.
#   anchorctl    the lockdown build. Not used by the API, which drives the
#                daemon over gRPC, but present so an operator debugging a chain
#                inside this container has the tool that reads one.
#
# `anchoradmin` is the unrestricted build from the same `make release` and is
# deliberately absent. It is the only one that can create a realm root from
# nothing, so it stays with whoever owns the genesis and never reaches a
# deployment host.
#
# ./bin arrives as a NAMED BUILD CONTEXT (`anchorbin`, declared in
# docker-compose.yml) rather than by widening this one to the repository root --
# which would sweep ./secrets into every build upload.
# ---------------------------------------------------------------------------
FROM ${NODE_BASE} AS anchorbins

# root for this stage, whatever the base ends on: the FIPS base ends on
# `USER node`, which cannot chmod what COPY wrote.
USER root

COPY --from=anchorbin anchord-linux-amd64   /out/anchord
COPY --from=anchorbin anchorctl-linux-amd64 /out/anchorctl

RUN set -eu; \
    chmod 0755 /out/anchord /out/anchorctl; \
    # A binary that cannot run here fails now rather than at the first boot,
    # where it presents as an API that cannot spawn its daemon.
    /out/anchord -h 2>&1 | grep -q -- '-socket'; \
    # And anchorctl must be the *locked* build. An unrestricted anchoradmin
    # renamed to anchorctl would ship a realm-root minting tool into every
    # deployment -- the one mistake with no way back. Asked rather than read
    # off its help, as anchor's scripts/client-is-locked.sh asks: the lockdown
    # build answers `root` as an unknown command, with exit status 2.
    if out=$(/out/anchorctl -socket /nonexistent/anchor.sock root -out /nonexistent/root.key 2>&1); \
      then status=0; else status=$?; fi; \
    if [ "$status" -ne 2 ] || ! printf '%s' "$out" | grep -q 'unknown command "root"'; then \
      echo "bin/anchorctl-linux-amd64 is not the lockdown build: asked for 'root', it answered (exit $status) $out" >&2; \
      exit 1; \
    fi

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
# build that can drift from it is not reproducible. The store in a build cache,
# as the app's is, so a rebuild after a lockfile change fetches only what changed.
RUN --mount=type=cache,id=guardian-api-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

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

# root until the image is assembled, for the mkdirs below; `USER node` at the
# end. The FIPS base ends on `USER node`, which cannot create /var/lib/anchor.
USER root
WORKDIR /srv/app

COPY --from=build --chown=node:node /srv/app/node_modules ./node_modules
COPY --from=build --chown=node:node /srv/app/dist         ./dist
COPY --from=build --chown=node:node /srv/app/package.json ./package.json
# The committed migration SQL. Applied at boot, so an image without it starts,
# migrates nothing, and fails on the first query -- which is why the API checks
# the folder exists rather than trusting this line to have been kept.
COPY --from=build --chown=node:node /srv/app/drizzle      ./drizzle

# Root-owned and not writable by the uid that executes them. This API supervises
# anchord, so a supervisor that could rewrite its own daemon is one that hands an
# RCE a persistent foothold for free.
COPY --from=anchorbins --chown=root:root --chmod=0755 /out/anchord   /usr/local/bin/anchord
COPY --from=anchorbins --chown=root:root --chmod=0755 /out/anchorctl /usr/local/bin/anchorctl

# The one place this container writes: the daemon's socket, its token, its pid
# file, and the directory -credentials-dir confines it to.
#
# Created here rather than left to the mount, because Docker only inherits
# ownership onto a fresh named volume from a directory that already exists in the
# image. Without this the mountpoint is invented root-owned, and an API running as
# `node` under `read_only: true` cannot create its socket -- which means a clean
# deployment never boots at all.
RUN mkdir -p /var/lib/anchor/creds \
    && chown -R node:node /var/lib/anchor \
    && chmod 700 /var/lib/anchor /var/lib/anchor/creds

# The collector's per-node credential file, shared with the collector container.
#
# Created here for exactly the reason above, and it is worth repeating because
# the failure is silent from this side and fatal on the other: Docker only
# inherits ownership onto a fresh named volume from a directory that already
# exists in the image. Without this the mountpoint is invented root-owned, the
# API cannot write the file, and the *collector* is what fails -- it waits for
# its token file and gives up after ten seconds, so a container that never wrote
# a file takes down the one that was going to read it.
RUN mkdir -p /srv/app/collector \
    && chown node:node /srv/app/collector \
    && chmod 700 /srv/app/collector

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
# The start period covers Keycloak's first boot as well as this one's: the API
# starts beside Keycloak rather than after it, and is not ready until Keycloak's
# keys are -- a first boot runs its migrations and the realm import.
# Probed every second until it first passes (--start-interval, Docker 25 and
# later; older engines ignore it), then at the interval: whatever waits on this
# being healthy starts as soon as it is, not up to an interval later.
HEALTHCHECK --interval=15s --start-interval=1s --timeout=5s --start-period=180s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "dist/main"]
