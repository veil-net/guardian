#!/usr/bin/env bash
#
# Removes what system-suite runs left on this host: their machines, their
# stacks, their networks, TLS volumes and images. Everything a run makes is
# named guardian-system-<run> or labelled guardian-system.run, and nothing else
# is touched -- not this host's own deployment, not the runner image.
#
#   ci/system/sweep.sh                 every run's
#   ci/system/sweep.sh --only RUN      one run's, at its own teardown
#   ci/system/sweep.sh --except RUN    every other run's, before a run starts
#
# Docker and bash only, so it runs on the CI host as it is and inside the runner.
set -uo pipefail

ONLY=""
EXCEPT=""
case "${1:-}" in
  --only) ONLY="${2:?--only wants a run}" ;;
  --except) EXCEPT="${2:?--except wants a run}" ;;
  "") ;;
  *) sed -n '8,10p' "$0" >&2; exit 2 ;;
esac

# Whether a name or label value belongs to the runs being swept.
mine() {
  local name="$1"
  case "$name" in guardian-system-*) ;; *) return 1 ;; esac
  if [ -n "$ONLY" ]; then case "$name" in "$ONLY" | "$ONLY"-* | "$ONLY"_* | "$ONLY"/*) return 0 ;; *) return 1 ;; esac; fi
  if [ -n "$EXCEPT" ]; then case "$name" in "$EXCEPT" | "$EXCEPT"-* | "$EXCEPT"_* | "$EXCEPT"/*) return 1 ;; esac; fi
  return 0
}

# Machines and the stack's containers: by label, and by compose project. Skip
# only the container executing sweep.sh itself (matched by $HOSTNAME against its
# container ID prefix, or ${ONLY}-runner during own teardown); dead runners from
# earlier killed runs ARE removed so their networks can be deleted too.
SELF_ID="${HOSTNAME:-}"
docker ps -a --filter label=guardian-system.run --format '{{.ID}} {{.Label "guardian-system.run"}} {{.Names}}' |
  while read -r id run name; do
    if [ -n "$SELF_ID" ] && [[ "$id" == "$SELF_ID"* || "$SELF_ID" == "$id"* ]]; then
      continue
    fi
    if [ -n "$ONLY" ] && [ "$name" = "${ONLY}-runner" ]; then
      continue
    fi
    mine "$run" && docker rm -f "$id" >/dev/null
  done
docker ps -a --filter label=com.docker.compose.project --format '{{.ID}} {{.Label "com.docker.compose.project"}}' |
  while read -r id project; do mine "$project" && docker rm -f "$id" >/dev/null; done

docker network ls --format '{{.Name}}' | while read -r name; do
  mine "$name" && docker network rm "$name" >/dev/null 2>&1
done
docker volume ls --format '{{.Name}}' | while read -r name; do
  mine "$name" && docker volume rm -f "$name" >/dev/null
done
# Image tags are <run>/<service>:<version>; the runner is guardian-system/runner.
docker image ls --format '{{.Repository}}:{{.Tag}}' | while read -r ref; do
  mine "${ref%%:*}" && docker image rm -f "$ref" >/dev/null 2>&1
done
true
