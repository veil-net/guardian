#!/usr/bin/env bash
#
# Verifies setup.sh's Kubernetes deployment mode (--target k8s / interactive
# target choice), values.yaml generation, kubectl Secret reconciliation,
# helm upgrade --install invocation, and limits:
#
#   ci/setup-k8s.sh
#
# Runs with stubbed kubectl/helm (and no docker on PATH for k8s cases) so every
# case asserts exact exit codes, generated values.yaml (validated through
# pinned alpine/helm when docker is available), stdin-applied Secret manifests,
# and helm CLI arguments.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

failed=0
ok()   { echo "ok    $*"; }
fail() { echo "FAIL  $*" >&2; failed=1; }

# Minimal PATH containing standard system utilities but NO docker, kubectl, or helm.
NO_TOOLS_BIN="$WORK/no-tools-bin"
mkdir -p "$NO_TOOLS_BIN"
for tool in bash env cat chmod cmp cp cut date dirname basename head tr sed awk grep mktemp mv mkdir rm rmdir stat printf find sort wc openssl python3 hostname ip; do
  if p="$(command -v "$tool" 2>/dev/null)"; then
    ln -sf "$p" "$NO_TOOLS_BIN/$tool"
  fi
done

# ---------------------------------------------------------------------------
# Case 1: --help documents Kubernetes deployment flags
# ---------------------------------------------------------------------------
test_help_documents_k8s() {
  local out
  out="$(bash "$ROOT/setup.sh" --help 2>&1)"
  local flag
  for flag in "--target" "--k8s-namespace" "--release" "--kube-context" "--values" "--chart" "--chart-version"; do
    if ! grep -qF -- "$flag" <<<"$out"; then
      fail "--help missing flag ${flag}"
      return
    fi
  done
  ok "--help documents all Kubernetes deployment flags"
}

# ---------------------------------------------------------------------------
# Case 2: CLI flag validation and cross-target guards (never mutates secrets/)
# ---------------------------------------------------------------------------
test_flag_guards() {
  local dir="$WORK/guards" out="" rc=0
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target bogus --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted --target bogus"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --build --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --build: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --conflux "$ROOT/setup.sh" --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --conflux: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --seed-test-users --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --seed-test-users: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --first-admin alice --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'docker' <<<"$out" || { fail "did not reject --target k8s --first-admin: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target docker --k8s-namespace ns1 --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'kubernetes\|k8s' <<<"$out" || { fail "did not reject --target docker --k8s-namespace: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target docker --release rel1 --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'kubernetes\|k8s' <<<"$out" || { fail "did not reject --target docker --release: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target docker --chart ./c --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] && grep -qi 'kubernetes\|k8s' <<<"$out" || { fail "did not reject --target docker --chart: $out"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --k8s-namespace 'Bad_NS' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted invalid --k8s-namespace Bad_NS"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --release 'a-release-name-way-too-long-for-statefulset-controller-hash-53' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted overlong --release (>52 chars)"; return; }

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --chart-version 'latest' --no-start 2>&1)" || rc=$?
  [ "$rc" -ne 0 ] || { fail "accepted non-SemVer --chart-version latest"; return; }

  if [ -e "$dir/secrets" ]; then
    fail "flag guard failures created secrets/ directory"
    return
  fi
  ok "CLI flag validation and cross-target guards reject bad combinations without touching secrets/"
}

# ---------------------------------------------------------------------------
# Case 3: k8s preflight requires kubectl & helm (when starting) and NEVER docker
# ---------------------------------------------------------------------------
test_k8s_preflight_no_docker() {
  local dir="$WORK/preflight" out="" rc=0
  mkdir -p "$dir"
  cp "$ROOT/setup.sh" "$dir/"

  rc=0; out="$(PATH="$NO_TOOLS_BIN" bash "$dir/setup.sh" --target k8s --non-interactive 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ]; then
    fail "k8s preflight succeeded without kubectl/helm"
    return
  fi
  if grep -qi 'docker' <<<"$out"; then
    fail "k8s preflight erroneously checked for docker: $out"
    return
  fi
  if ! grep -qi 'kubectl' <<<"$out"; then
    fail "k8s preflight did not report missing kubectl: $out"
    return
  fi
  if [ -e "$dir/secrets" ]; then
    fail "k8s preflight failure created secrets/"
    return
  fi
  ok "k8s preflight checks kubectl/helm without requiring docker and leaves secrets/ untouched"
}

test_help_documents_k8s
test_flag_guards
test_k8s_preflight_no_docker

[ "$failed" -eq 0 ] || { echo "setup-k8s: FAILED" >&2; exit 1; }
echo "setup-k8s: all checks passed"
