# The system suite's runner: everything the run does, in one container, so the
# host needs Docker and nothing else (the CI rule every check follows).
#
# Playwright's own image, at the version the app's lockfile resolved (run.sh
# passes it), for the browser; Docker's CLI with compose and buildx, for the
# stack and the machines, driven through the host's socket; and what setup.sh
# needs -- python3, openssl, git -- plus curl for the conflux release and
# util-linux for flock.
ARG PLAYWRIGHT_VERSION
ARG DOCKER_CLI=docker:28-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d

FROM ${DOCKER_CLI} AS docker

FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 openssl git curl util-linux ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins

# pnpm on PATH, at whatever version package.json pins: corepack fetches it on
# first use, while the runner still has a way out.
RUN corepack enable pnpm
