# The system suite's runner: everything the run does, in one container, so the
# host needs Docker and nothing else (the CI rule every check follows).
#
# Playwright's own image, the one app/e2e/docker.sh runs the console's suite
# in (run.sh passes it), for the browser; Docker's CLI with compose and buildx,
# for the stack and the machines, driven through the host's socket; what
# setup.sh needs -- python3, openssl -- and inside.sh, git, to list the
# checkout it copies; plus curl for the conflux release and util-linux for flock.
ARG PLAYWRIGHT_IMAGE
ARG DOCKER_CLI=docker:29-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25

FROM ${DOCKER_CLI} AS docker

FROM ${PLAYWRIGHT_IMAGE}

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 openssl git curl util-linux ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins

# pnpm on PATH, at whatever version package.json pins: corepack fetches it on
# first use, while the runner still has a way out. Node 25 and later ship no
# corepack, and Playwright's image is on 26, so an image that lacks it gets the
# one ci/run.sh installs (COREPACK, which run.sh passes from there), in a prefix
# of its own: npm's global one already holds the image's yarn, which corepack's
# shims would collide with.
ARG COREPACK
RUN command -v corepack >/dev/null \
        || npm install --global --prefix /opt/corepack --no-fund --no-audit --loglevel=error "${COREPACK:?}"; \
    PATH="/opt/corepack/bin:$PATH" corepack enable --install-directory /usr/local/bin pnpm
