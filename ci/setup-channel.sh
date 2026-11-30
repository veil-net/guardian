#!/usr/bin/env bash
#
# Says whether setup.sh chooses the conflux channel it documents, however it is told:
#
#   ci/setup-channel.sh
#
# The channel is `latest`, the production release, unless a run names another; `--channel`
# names one; and a channel once named, or a conflux once given, is kept by a later run that
# names neither (docs/deployment.md, "conflux and the anchor pair"). A deployment on the wrong
# channel is an API that refuses to boot, so each of those is run here, and each refusal.
#
# It is setup.sh itself that runs, in a scratch copy of what its preflight reads: the script,
# .env.example, and the secrets/.env an earlier run would have left. docker, openssl and
# python3 are stood in for. The preflight asks only that the first two are there, and python3
# is asked one thing before the settings, which release the channel is on GitHub: the
# stand-in fails, which a run with --no-start warns of and goes on from. Every run then stops
# at its settings, which the scratch copy leaves unfilled. So nothing is fetched, built or
# started, no network is needed, and what is read is the line setup.sh states its choice in.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir "$WORK/bin"
printf '#!/bin/sh\nexit 0\n' > "$WORK/bin/docker"
printf '#!/bin/sh\necho "OpenSSL 3.0.0"\n' > "$WORK/bin/openssl"
printf '#!/bin/sh\nexit 1\n' > "$WORK/bin/python3"
chmod +x "$WORK/bin/docker" "$WORK/bin/openssl" "$WORK/bin/python3"
# A conflux to hand over: only that it exists is asked before the settings.
: > "$WORK/conflux-linux-amd64"

failed=0

# expect NAME PRIOR WANT [ARG...]: a run of setup.sh with ARGs says WANT, the deployment's
# last run having left PRIOR as its channel (`-` for a first run; `local+` for a conflux given
# whose copy is still in api/conflux-local/, `local` for one whose copy is gone).
expect() {
  local name="$1" prior="$2" want="$3" tree="$WORK/tree" said
  shift 3
  rm -rf "$tree"
  mkdir -p "$tree"
  cp "$ROOT/setup.sh" "$ROOT/.env.example" "$tree/"
  if [ "$prior" != - ]; then
    mkdir "$tree/secrets"
    printf 'CONFLUX_CHANNEL=%s\n' "${prior%+}" > "$tree/secrets/.env"
  fi
  if [ "$prior" = local+ ]; then
    mkdir -p "$tree/api/conflux-local"
    : > "$tree/api/conflux-local/conflux"
  fi
  said="$(PATH="$WORK/bin:$PATH" bash "$tree/setup.sh" --no-start "$@" 2>&1 || true)"
  if grep -qF -- "$want" <<<"$said"; then
    echo "ok    ${name}"
  else
    echo "FAIL  ${name}: setup.sh $* did not say \"${want}\". It said:"
    sed 's/^/        /' <<<"$said"
    failed=1
  fi
}

expect "a first run takes the production release" \
  - "conflux      latest, the production release"
expect "a first run takes the channel it is told" \
  - "conflux      dev-latest, named by --channel" --channel dev-latest
expect "a first run told latest says who chose it" \
  - "conflux      latest, named by --channel" --channel latest
expect "a channel that is not one is refused" \
  - "--channel stable: the channels are latest" --channel stable

expect "a later run keeps dev-latest" \
  dev-latest "conflux      dev-latest, the channel an earlier run named"
expect "a later run is taken back to latest by name" \
  dev-latest "conflux      latest, named by --channel" --channel latest
expect "a later run on latest stays there" \
  latest "conflux      latest, the production release"
expect "a later run is moved to dev-latest by name" \
  latest "conflux      dev-latest, named by --channel" --channel dev-latest
expect "a channel setup.sh never wrote is not kept" \
  stable "conflux      latest, the production release"

expect "a conflux once given is built from again" \
  local+ "conflux      local: the one an earlier run was given"
expect "a conflux given whose copy is gone is refused, not replaced" \
  local "no longer holds it"
expect "a channel named takes a given conflux's place" \
  local+ "conflux      latest, named by --channel" --channel latest
expect "a conflux given takes a channel's place" \
  dev-latest "conflux      local: ${WORK}/conflux-linux-amd64, one build" --conflux "$WORK/conflux-linux-amd64"

expect "a channel and a conflux together are refused" \
  - "two answers to one question" --channel latest --conflux "$WORK/conflux-linux-amd64"
expect "a channel with nothing to build is refused" \
  - "--skip-build builds nothing" --skip-build --channel latest

[ "$failed" -eq 0 ] || { echo "setup-channel: setup.sh does not choose the channel it documents" >&2; exit 1; }
echo "setup-channel: setup.sh chooses the conflux channel as documented"
