#!/usr/bin/env bash
#
# Builds and pushes the FIPS-capable Node.js base image.
#
# This is a release job, not a deployment step. setup.sh never calls it: it only
# checks whether the image NODE_BASE names is present or pullable, and stops if
# it is not. The image is a build artifact like any other -- produced once here,
# pushed to a registry, and pulled by every host that deploys.
#
# That separation is the whole point. This compiles two OpenSSL versions and
# Node from source, which takes 30-60 minutes; a deployment script that could
# silently start doing that is a deployment script nobody can time.
#
#   ./build-node-fips.sh                        build locally
#   ./build-node-fips.sh --push                 build, then push
#   ./build-node-fips.sh --tag IMAGE --push     build and push under another tag
#   ./build-node-fips.sh --platform linux/arm64 build for another architecture
#
# Why the image exists: official Node builds do not ship the OpenSSL FIPS
# module. node-fips/Dockerfile links Node against a shared OpenSSL that loads
# the CMVP-validated provider. FIPS is opt-in precisely because this is the
# expensive part -- see docs/fips.md.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The Node version node-fips/Dockerfile pins, and the tag named for it: the
# image *is* that Node build -- there is no floating "latest" worth having for a
# base whose whole value is being a known, auditable artifact. Read before the
# preflight, which names a missing Dockerfile, so it must not stop the script.
PINNED_NODE="$(sed -n 's/^ARG NODE_VERSION=\(.*\)$/\1/p' "${ROOT}/node-fips/Dockerfile" 2>/dev/null | head -1)" || true
DEFAULT_TAG="guardian/node-fips:${PINNED_NODE:-?}"

TAG="$DEFAULT_TAG"
PUSH=0
FORCE=0
PLATFORM=""

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=""; G=""; Y=""; R=""; D=""; N=""
fi

step() { printf '%s==>%s %s%s%s\n' "$G" "$N" "$B" "$*" "$N"; }
info() { printf '    %s\n' "$*"; }
skip() { printf '    %sreuse%s %s\n' "$D" "$N" "$*"; }
warn() { printf '%swarn%s %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '%sfatal%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

usage() {
  cat <<EOF
Usage: ./build-node-fips.sh [options]

Builds -- and optionally pushes -- the FIPS-capable Node.js base image that
api/, mcp/, and app/ are built FROM when NODE_BASE names it.

This is a release job. setup.sh does not call it and will not build this image;
it errors if the image is missing. Produce it here, push it, deploy from the
registry.

Options:
  --tag IMAGE        Build under this tag. Default: ${DEFAULT_TAG}
  --push             Push after a successful build and verify.
  --force            Rebuild from source even if the image is already present.
  --platform P       Build for a specific platform, e.g. linux/arm64. Requires
                     buildx for anything but this host's own architecture.
  -h, --help         This message.

A cold build takes 30-60 minutes: two OpenSSL versions and Node, all from
source. Nothing else in this repository is remotely that expensive.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --tag)      [ $# -ge 2 ] || die "--tag needs an image name"; TAG="$2"; shift 2 ;;
    --platform) [ $# -ge 2 ] || die "--platform needs a value"; PLATFORM="$2"; shift 2 ;;
    --push)     PUSH=1; shift ;;
    --force)    FORCE=1; shift ;;
    -h|--help)  usage; exit 0 ;;
    *)          usage >&2; die "unknown argument: $1" ;;
  esac
done

step "Preflight"

command -v docker >/dev/null 2>&1 || die "docker not found"
docker info >/dev/null 2>&1 || die "cannot talk to the docker daemon"
[ -f "${ROOT}/node-fips/Dockerfile" ] || die "node-fips/Dockerfile not found under ${ROOT}"
[ -n "$PINNED_NODE" ] || die "node-fips/Dockerfile pins no NODE_VERSION"

info "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?')"
info "target ${TAG}"
[ -n "$PLATFORM" ] && info "platform ${PLATFORM}"

# Is the pin still its line's newest release, where Node's security fixes land?
# Best effort and never fatal: this has to work on a host with no route to
# nodejs.org, and it exists because a pinned version rots silently -- the build
# keeps succeeding, and nothing else here would mention a fix it is missing. A
# newer LTS line is only mentioned: moving the line is deliberate (the policy is
# in node-fips/Dockerfile).
info "pinned node ${PINNED_NODE}"
if command -v curl >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  # index.json lists the newest release first: the line's newest, then the newest LTS.
  # Unreachable, read meets EOF and fails, which set -e must not take as fatal.
  read -r LINE_NEWEST LATEST_LTS < <(curl -fsS --max-time 10 https://nodejs.org/dist/index.json 2>/dev/null \
    | python3 -c 'import sys, json
rows = json.load(sys.stdin)
v = lambda r: r["version"].lstrip("v")
print(next(v(r) for r in rows if v(r).split(".")[0] == sys.argv[1]), next(v(r) for r in rows if r.get("lts")))' "${PINNED_NODE%%.*}" 2>/dev/null) || true
  if [ -z "${LINE_NEWEST:-}" ]; then
    info "${D}could not reach nodejs.org; skipping the staleness check${N}"
  elif [ "$LINE_NEWEST" != "$PINNED_NODE" ]; then
    warn "node-fips/Dockerfile pins ${PINNED_NODE}, but ${LINE_NEWEST} is the newest on its line, and may carry security fixes it lacks.
    Bump NODE_VERSION and NODE_SHA256 together:
      curl -s https://nodejs.org/dist/v${LINE_NEWEST}/SHASUMS256.txt | grep 'node-v${LINE_NEWEST}.tar.xz\$'
    Building anyway."
  fi
  if [ -n "${LATEST_LTS:-}" ] && [ "${LATEST_LTS%%.*}" != "${PINNED_NODE%%.*}" ]; then
    info "${D}Node ${LATEST_LTS%%.*} is the newest LTS line; this base stays on ${PINNED_NODE%%.*} until node-fips/ is moved to it${N}"
  fi
fi

# Checked before the hour is spent rather than after it. A build that succeeds
# and then cannot be pushed has wasted the only expensive part of this script.
#
# A registry host, not just a path: Docker reads the first part of a name as a
# host only when it has a dot or a colon in it, or is localhost, and anything
# else goes to Docker Hub -- guardian/node-fips would be pushed to, and later
# pulled from, a Docker Hub namespace this project does not own.
if [ "$PUSH" -eq 1 ]; then
  registry=""
  case "$TAG" in */*) registry="${TAG%%/*}" ;; esac
  case "$registry" in
    *.* | *:* | localhost) : ;;
    *) die "--push needs a tag naming a registry host, e.g. registry.example/node-fips:${PINNED_NODE}
    '${TAG}' would go to Docker Hub, into a namespace this project does not own." ;;
  esac
  info "will push to ${TAG}"
fi

# --------------------------------------------------------------------------
# produce the image
# --------------------------------------------------------------------------
step "Build"

if [ "$FORCE" -eq 0 ] && docker image inspect "$TAG" >/dev/null 2>&1; then
  skip "${TAG} already present (--force to rebuild)"
else
  warn "compiling two OpenSSL versions and Node from source. 30-60 minutes."
  # Not backgrounded and not quietened: the reason this is a separate script is
  # so the operator can watch the thing that takes an hour.
  DOCKER_BUILDKIT=1 docker build \
    ${PLATFORM:+--platform "$PLATFORM"} \
    -t "$TAG" "${ROOT}/node-fips" \
    || die "build failed -- ${TAG} was not produced"
  info "built ${TAG}"
fi

# --------------------------------------------------------------------------
# prove it is what it claims, before anything depends on it
# --------------------------------------------------------------------------
step "Verify"

probe() {
  docker run --rm --entrypoint node ${PLATFORM:+--platform "$PLATFORM"} "$TAG" "$@" 2>/dev/null || true
}

NODE_VERSION="$(probe --version)"
# The uid `node` resolves to. docker-compose.yml owns the app's Next cache tmpfs
# with it and it differs by base -- 10001 here, 1000 in the stock image -- so it
# is reported rather than assumed. setup.sh reads it off the image.
NODE_UID="$(docker run --rm --entrypoint id ${PLATFORM:+--platform "$PLATFORM"} "$TAG" -u node 2>/dev/null || true)"

# The discriminator that cannot be faked by configuration.
#
# `crypto.getFips()` is 1 here, where the provider is wired in (the image's
# build refuses to finish otherwise), but `crypto.setFips(true)` succeeds on the
# stock image too -- Node flips OpenSSL's flag whether or not a validated
# provider is behind it -- so neither proves which OpenSSL is underneath.
#
# Linking against a *shared* OpenSSL is what this image is: node_shared_openssl
# is false in every official build and true only when Node was configured with
# --shared-openssl, which is what node-fips/Dockerfile does so the validated
# fips.so can be loaded at all.
SHARED_SSL="$(probe -p 'process.config.variables.node_shared_openssl')"
OPENSSL_VERSION="$(probe -p 'process.versions.openssl')"
# Read getFips() directly without calling setFips(true), so a broken
# default-on openssl.cnf cannot pass verification and be pushed.
FIPS_ACTIVE="$(probe -e 'process.stdout.write(String(require("crypto").getFips()))')"

info "node            ${NODE_VERSION:-?}"
info "openssl         ${OPENSSL_VERSION:-?}"
info "node uid        ${NODE_UID:-?}"
info "shared openssl  ${SHARED_SSL:-?}"
info "fips active     ${FIPS_ACTIVE:-?}"

[ -n "$NODE_UID" ] || die "${TAG} has no 'node' user -- api/Dockerfile ends on USER node"

if [ "$SHARED_SSL" != "true" ]; then
  die "${TAG} was NOT built against a shared OpenSSL.

    node_shared_openssl is '${SHARED_SSL:-unset}'. This image therefore cannot
    load the validated fips.so, whatever crypto.getFips() reports -- so it is
    an ordinary Node image wearing the guardian/node-fips name, which is worse
    than not having it. Refusing to go further; do not push this."
fi

if [ "$FIPS_ACTIVE" != "1" ]; then
  die "${TAG} links shared OpenSSL but FIPS mode is not active by default.
    The provider is missing or openssl.cnf does not enable it. Do not push this."
fi

info "${G}verified: shared OpenSSL, FIPS mode active by default${N}"

# --------------------------------------------------------------------------
# publish
# --------------------------------------------------------------------------
if [ "$PUSH" -eq 1 ]; then
  step "Push"
  docker push "$TAG" || die "push failed.
    If this is an authentication error: docker login <registry>, then re-run.
    The image is built and verified locally, so a re-run skips straight to here."
  info "pushed ${TAG}"
fi

cat <<EOF

${B}Done.${N} ${TAG}

  Opt a deployment into it:

      NODE_BASE=${TAG}     in secrets/.env (.env.example before the
                                    first run), then ./setup.sh

  setup.sh checks for the image and pulls it if the host can; it never builds
  it, and errors if it cannot be found.
EOF
[ "$PUSH" -eq 1 ] || warn "${TAG} was not pushed: other hosts cannot pull it. Re-run with --push when it should go to a registry."
