#!/usr/bin/env bash
#
# Fetches anchor's prebuilt linux/amd64 pair (anchord and the lockdown anchorctl)
# from public veil-net/anchor-public-releases into OUT, verifying SHA-256 digests
# against manifest.json and proving anchorctl is the lockdown build:
#
#   ci/anchor-pair.sh [--channel dev-latest] OUT
#
# What guardian's suites run. Both `latest` and `dev-latest` are pinned to the
# production genesis and published without anchor source code, kyberspaced, or
# mobile bindings. No token is required; ANCHOR_RELEASE_TOKEN (falling back to
# GITHUB_TOKEN, GH_TOKEN, or `gh auth token`) is used only to raise GitHub API
# rate limits.
#
# Cached under GUARDIAN_CI_CACHE by the pair's two SHA-256 digests, so repeat
# runs on the same release are a local copy with no binary download.
set -euo pipefail

usage="usage: ci/anchor-pair.sh [--channel dev-latest|latest] OUT"
CHANNEL="dev-latest"
while [ $# -gt 0 ]; do
  case "$1" in
    --channel) CHANNEL="${2:?$usage}"; shift 2 ;;
    -h | --help) sed -n '3,14p' "$0"; exit 0 ;;
    --*) echo "anchor-pair: unknown flag $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
[ $# -eq 1 ] || { echo "$usage" >&2; exit 2; }
OUT="$1"
case "$CHANNEL" in
  dev-latest | latest) ;;
  *) echo "anchor-pair: unsupported channel '${CHANNEL}' (expected dev-latest or latest)" >&2; exit 2 ;;
esac

die() { echo "anchor-pair: $*" >&2; exit 1; }

REPO_SLUG="${ANCHOR_RELEASES_REPO:-veil-net/anchor-public-releases}"
API_URL="${GITHUB_API_URL:-https://api.github.com}"
API_URL="${API_URL%/}"

TOKEN="${ANCHOR_RELEASE_TOKEN:-${GITHUB_TOKEN:-${GH_TOKEN:-}}}"
if [ -z "$TOKEN" ] && [ "$API_URL" = "https://api.github.com" ] && command -v gh >/dev/null 2>&1; then
  TOKEN="$(gh auth token 2>/dev/null || true)"
fi
NODE_IMAGE="${NODE_IMAGE:-node:26-trixie-slim}"
run_node() {
  if command -v node >/dev/null 2>&1; then
    node "$@"
  else
    docker run --rm -i "$NODE_IMAGE" node "$@"
  fi
}

# Token is optional (public repository) and passed to curl via stdin (-H @-), never on the command line.
gh_get() {
  local accept=$1 url=$2
  if [ -n "$TOKEN" ]; then
    printf 'Authorization: Bearer %s\n' "$TOKEN" |
      curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
        -H @- -H "Accept: ${accept}" -H 'X-GitHub-Api-Version: 2022-11-28' \
        "$url"
  else
    curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
      -H "Accept: ${accept}" -H 'X-GitHub-Api-Version: 2022-11-28' \
      "$url"
  fi
}

gh_download() {
  local asset_id=$1 dest=$2
  if [ -n "$TOKEN" ]; then
    printf 'Authorization: Bearer %s\n' "$TOKEN" |
      curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
        -H @- -H 'Accept: application/octet-stream' -H 'X-GitHub-Api-Version: 2022-11-28' \
        -o "$dest" \
        "${API_URL}/repos/${REPO_SLUG}/releases/assets/${asset_id}"
  else
    curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
      -H 'Accept: application/octet-stream' -H 'X-GitHub-Api-Version: 2022-11-28' \
      -o "$dest" \
      "${API_URL}/repos/${REPO_SLUG}/releases/assets/${asset_id}"
  fi
}

release_json="$(gh_get 'application/vnd.github+json' \
  "${API_URL}/repos/${REPO_SLUG}/releases/tags/${CHANNEL}")" ||
  die "failed to read release '${CHANNEL}' from ${REPO_SLUG}"

read -r rel_id manifest_id anchord_id anchord_gh_sha anchorctl_id anchorctl_gh_sha < <(
  printf '%s' "$release_json" | run_node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const byName = new Map((r.assets || []).map((a) => [a.name, a]));
    const pick = (n) => {
      const a = byName.get(n);
      if (!a || !a.id) { console.error(`missing asset ${n}`); process.exit(1); }
      const d = typeof a.digest === "string" && a.digest.startsWith("sha256:") ? a.digest.slice(7) : "-";
      return [String(a.id), d];
    };
    const [mid] = pick("manifest.json");
    const [did, dsha] = pick("anchord-linux-amd64");
    const [cid, csha] = pick("anchorctl-linux-amd64");
    process.stdout.write([String(r.id || 0), mid, did, dsha, cid, csha].join(" ") + "\n");
  '
) || die "release '${CHANNEL}' on ${REPO_SLUG} is missing required assets"

manifest_json="$(gh_get 'application/octet-stream' \
  "${API_URL}/repos/${REPO_SLUG}/releases/assets/${manifest_id}")" ||
  die "failed to download manifest.json from ${REPO_SLUG} (${CHANNEL})"

read -r pin anchord_sha anchorctl_sha < <(
  printf '%s' "$manifest_json" | run_node -e '
    const m = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (m.formatVersion !== 1) { console.error(`unsupported manifest formatVersion ${m.formatVersion}`); process.exit(1); }
    if (typeof m.pin !== "string" || !/^realm[a-z2-7]{52}$/.test(m.pin)) { console.error(`invalid pin ${m.pin}`); process.exit(1); }
    const byName = new Map((m.binaries || []).map((b) => [b.name, b]));
    const shaOf = (n) => {
      const b = byName.get(n);
      if (!b || typeof b.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(b.sha256)) {
        console.error(`invalid manifest entry for ${n}`);
        process.exit(1);
      }
      return b.sha256;
    };
    process.stdout.write([m.pin, shaOf("anchord-linux-amd64"), shaOf("anchorctl-linux-amd64")].join(" ") + "\n");
  '
) || die "invalid manifest.json on ${REPO_SLUG} (${CHANNEL})"

if [ "$anchord_gh_sha" != "-" ] && [ "$anchord_gh_sha" != "$anchord_sha" ]; then
  die "GitHub asset digest for anchord-linux-amd64 (${anchord_gh_sha}) disagrees with manifest.json (${anchord_sha})"
fi
if [ "$anchorctl_gh_sha" != "-" ] && [ "$anchorctl_gh_sha" != "$anchorctl_sha" ]; then
  die "GitHub asset digest for anchorctl-linux-amd64 (${anchorctl_gh_sha}) disagrees with manifest.json (${anchorctl_sha})"
fi

CACHE="${GUARDIAN_CI_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/guardian-ci}"
kept="${CACHE}/anchor-pair/${anchord_sha:0:12}-${anchorctl_sha:0:12}"

pair_valid() {
  local dir=$1
  [ -x "${dir}/anchord-linux-amd64" ] && [ -x "${dir}/anchorctl-linux-amd64" ] || return 1
  [ "$(sha256sum "${dir}/anchord-linux-amd64" | cut -d' ' -f1)" = "$anchord_sha" ] || return 1
  [ "$(sha256sum "${dir}/anchorctl-linux-amd64" | cut -d' ' -f1)" = "$anchorctl_sha" ] || return 1
}

if pair_valid "$kept"; then
  echo "anchor-pair: ${CHANNEL} (release ${rel_id}, pinned to ${pin}) already cached (${kept})"
else
  mkdir -p "$(dirname "$kept")" "${CACHE}/locks"
  exec 9>"${CACHE}/locks/anchor-pair-${anchord_sha:0:12}-${anchorctl_sha:0:12}.lock"
  flock 9
  if pair_valid "$kept"; then
    echo "anchor-pair: ${CHANNEL} (release ${rel_id}, pinned to ${pin}) already cached (${kept})"
  else
    staged="$(mktemp -d "${kept}.new.XXXXXX")"
    trap 'rm -rf "$staged"' EXIT
    echo "anchor-pair: downloading ${CHANNEL} (release ${rel_id}, pinned to ${pin}) from ${REPO_SLUG}"
    gh_download "$anchord_id" "${staged}/anchord-linux-amd64"
    gh_download "$anchorctl_id" "${staged}/anchorctl-linux-amd64"
    chmod 0755 "${staged}/anchord-linux-amd64" "${staged}/anchorctl-linux-amd64"
    pair_valid "$staged" || die "downloaded binaries failed SHA-256 verification against manifest.json"
    rm -rf "$kept"
    mv -T "$staged" "$kept"
    trap - EXIT
  fi
  exec 9>&-
fi
pair_valid "$kept" || die "cached anchor pair at ${kept} failed verification"

# The lockdown anchorctl answers `root` as an unknown command, exit 2: a pair whose anchorctl
# can mint a realm root is refused here, as the image refuses it.
if out=$("${kept}/anchorctl-linux-amd64" -socket /nonexistent/anchor.sock root -out /nonexistent/root.key 2>&1); then
  status=0
else
  status=$?
fi
if [ "$status" -ne 2 ] || ! grep -q 'unknown command "root"' <<<"$out"; then
  die "anchorctl is not the lockdown build: asked for 'root', it answered (exit ${status}) ${out}"
fi

mkdir -p "$OUT"
install -m 0755 "${kept}/anchord-linux-amd64" "${kept}/anchorctl-linux-amd64" "$OUT/"
echo "anchor-pair: ${OUT}/anchord-linux-amd64 (${anchord_sha:0:12}) and anchorctl-linux-amd64 (${anchorctl_sha:0:12}), ${CHANNEL}, pinned to ${pin}"
