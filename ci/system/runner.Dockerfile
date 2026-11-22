# The system suite's runner: everything the run does, in one container, so the
# host needs Docker and nothing else (the CI rule every check follows).
#
# Playwright's own image, at the version the app's lockfile resolved (run.sh
# passes it), for the browser; Docker's CLI with compose and buildx, for the
# stack and the machines, driven through the host's socket; and what setup.sh
# needs -- python3, openssl, git -- plus curl for the conflux release and
# util-linux for flock.
ARG PLAYWRIGHT_VERSION
ARG DOCKER_CLI=docker:29-cli@sha256:5e6baf67325a79f64ed3bed6863954d5e05d0f3d4e57cbdb14809346814bbfdb

FROM ${DOCKER_CLI} AS docker

FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 openssl git curl util-linux ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins

# pnpm on PATH, at whatever version package.json pins: corepack fetches it on
# first use, while the runner still has a way out. Node 25 and later ship no
# corepack, and Playwright's image is on 26, so an image that lacks it gets the
# one ci/run.sh installs, in a prefix of its own: npm's global one already holds
# the image's yarn, which corepack's shims would collide with.
RUN command -v corepack >/dev/null \
        || npm install --global --prefix /opt/corepack --no-fund --no-audit --loglevel=error corepack@0.36.0; \
    PATH="/opt/corepack/bin:$PATH" corepack enable --install-directory /usr/local/bin pnpm
