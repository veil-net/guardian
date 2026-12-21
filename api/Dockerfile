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
#   docker compose build --build-arg NODE_BASE=guardian/node-fips:24.23.0 api

ARG NODE_BASE=node:26-trixie-slim
ARG PNPM_VERSION=12.30.1

# Where this deployment's anchord, and the conflux its machines are handed, come
# from: `latest`, the production release, or `dev-latest`, fetched from
# conflux's release; or `local`, a conflux handed over (setup.sh --conflux), for
# CI and for an install with no way out. setup.sh takes `latest` unless told
# otherwise and writes the channel into secrets/.env; built with none, the build
# stops.
ARG CONFLUX_CHANNEL=unset

# ---------------------------------------------------------------------------
# Stage 0: conflux, which carries the anchor pair
#
# conflux is what every machine this guardian commissions runs, and what this
# API's anchord comes out of: each build carries the pinned anchord and the
# lockdown anchorctl from anchor's release for its channel. So one release is
# both what GET /conflux hands out and the daemon the API supervises, and
# nothing anchor-related is built or copied in here: no anchor checkout, no Go
# toolchain, no binaries in ./bin.
#
#   anchord      what this API supervises: the signer, and each realm's admin
#                node. Pinned to one genesis, so it refuses to run an anchor
#                from another tree or sign beneath one; the API proves at boot
#                that it is this guardian's genesis, and will not run otherwise.
#   anchorctl    the lockdown build. Not used by the API, which drives the
#                daemon over gRPC, but on PATH so an operator debugging a chain
#                inside this container has the tool that reads one.
#
# `anchoradmin` is the unrestricted build, and conflux never carries it: it is
# the only one that can create a realm root from nothing, so it stays with
# whoever owns the genesis. A release that lists one is refused whole.
#
# What staging checks (src/conflux/conflux.release.ts, which the running API's
# updater uses too): every fetched file against the release document's digest
# and against SHA256SUMS; then the linux build run and asked, so its anchorctl
# must refuse `root` (exit 2, `unknown command "root"`), the pair cut out of it
# must be the one `conflux version` names, and that anchord's -h must name
# -socket. Any of it failing fails the build.
# ---------------------------------------------------------------------------

# A channel's newest release, from GitHub.
#
# CONFLUX_RELEASE is the cache key: the SHA-256 of the release's SHA256SUMS
# (`sha256:<hex>`), the digest GitHub lists for it, which setup.sh and CI read
# before they build. As a build argument it decides whether the stage below is
# run again: a new release of the channel is a new value, staged afresh, and the
# same release reuses what was staged, so this stage is never answered from a
# stale layer and never fetches what it already has. The stage refuses a release
# whose SHA256SUMS is no longer that one, so a tag republished in between fails
# the build instead of mixing two. Every fetch here is tried again on a 5xx or
# no answer, which GitHub's release downloads give often enough
# (src/conflux/conflux.release.ts, RetryPolicy).
FROM ${NODE_BASE} AS conflux-github
ARG CONFLUX_CHANNEL
ARG CONFLUX_RELEASE=

# root for the build stages, whatever the base ends on: the FIPS base ends on
# `USER node`, which cannot create /opt/conflux.
USER root

# The two files staging is, and nothing else of the source: a change anywhere
# else must not fetch the release again.
WORKDIR /stage
COPY src/conflux/conflux.release.ts src/conflux/conflux.release.ts
COPY scripts/conflux.mjs scripts/conflux.mjs

# Node runs the module directly, its types stripped. NODE_USE_ENV_PROXY so a
# build behind a proxy (HTTPS_PROXY, a predefined build argument) reaches GitHub.
# An optional BuildKit secret (`--secret id=github_token,...`) authenticates the
# release-metadata call to api.github.com (never written to any image layer) so
# GitHub-hosted runners do not hit the 60 req/hr unauthenticated IP rate limit.
RUN --mount=type=secret,id=github_token,required=false set -eu; \
    case "${CONFLUX_CHANNEL}" in \
      latest|dev-latest) ;; \
      *) echo "CONFLUX_CHANNEL must be latest or dev-latest here, not '${CONFLUX_CHANNEL}'" >&2; exit 1 ;; \
    esac; \
    case "${CONFLUX_RELEASE}" in \
      sha256:????????????????????????????????????????????????????????????????) ;; \
      *) echo "CONFLUX_RELEASE is '${CONFLUX_RELEASE}', and wants the release of ${CONFLUX_CHANNEL} to stage: sha256: and the SHA-256 of its SHA256SUMS. ./setup.sh reads it before it builds; by hand, --build-arg CONFLUX_RELEASE=sha256:\$(curl -fsSL --retry 5 https://github.com/veil-net/conflux/releases/download/${CONFLUX_CHANNEL}/SHA256SUMS | sha256sum | cut -c1-64)" >&2; exit 1 ;; \
    esac; \
    if [ -s /run/secrets/github_token ]; then \
      GITHUB_TOKEN="$(cat /run/secrets/github_token)"; \
      export GITHUB_TOKEN; \
    fi; \
    NODE_USE_ENV_PROXY=1 node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/conflux.mjs \
      stage --channel "$CONFLUX_CHANNEL" --out /opt/conflux --release "$CONFLUX_RELEASE"

FROM conflux-github AS conflux-latest
FROM conflux-github AS conflux-dev-latest

# A conflux handed over, which setup.sh --conflux copies into api/conflux-local/
# (gitignored) before it builds: one linux/amd64 build as `conflux`, or a release
# directory's SHA256SUMS and the builds it lists. Nothing is fetched, and the
# release is marked local: the API runs it, hands it out, and never asks GitHub
# for another. What is asked of its linux build is the same.
FROM ${NODE_BASE} AS conflux-local
USER root
WORKDIR /stage
COPY src/conflux/conflux.release.ts src/conflux/conflux.release.ts
COPY scripts/conflux.mjs scripts/conflux.mjs
COPY conflux-local/ /tmp/conflux-local/
RUN set -eu; \
    from=/tmp/conflux-local; \
    [ ! -f "$from/conflux" ] || from="$from/conflux"; \
    node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/conflux.mjs \
      stage-local --from "$from" --out /opt/conflux

# Built with no channel: said here, rather than as an image nobody can pull.
FROM ${NODE_BASE} AS conflux-unset
RUN echo "CONFLUX_CHANNEL is not set. Run ./setup.sh, which takes latest unless --channel names dev-latest, or setup.sh --conflux FILE for a local conflux." >&2; exit 1

FROM conflux-${CONFLUX_CHANNEL} AS conflux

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

# The release the image was built with: every build GET /conflux hands out, and
# the anchord the API supervises (/opt/conflux/anchord), until the updater fetches
# a newer one into the conflux volume. Root-owned and not writable by the uid that
# runs it: this API supervises anchord, so a supervisor that could rewrite its own
# daemon is one that hands an RCE a persistent foothold for free. Whatever the API
# writes, every boot has this to fall back on, and a release kept in the volume
# runs again only once GitHub vouches for its bytes (AnchorBinary).
COPY --from=conflux --chown=root:root --chmod=0555 /opt/conflux /opt/conflux
# The lockdown anchorctl, for an operator in the container.
RUN ln -s /opt/conflux/anchorctl /usr/local/bin/anchorctl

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

# The conflux releases the updater fetched since the image was built, for the
# same reason: the conflux volume lands here, and must find it owned by `node`.
RUN mkdir -p /var/lib/conflux \
    && chown node:node /var/lib/conflux \
    && chmod 700 /var/lib/conflux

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

ARG CONFLUX_CHANNEL
ENV NODE_ENV=production
ENV PORT=3001
# The channel this image was built for, which the updater keeps current, or
# `local`. Not a setting: an image built for dev-latest runs dev-latest, and the
# release in /opt/conflux is that channel's.
ENV CONFLUX_CHANNEL=${CONFLUX_CHANNEL}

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
