#!/usr/bin/env bash
#
# Verifies the Kubernetes Helm chart (`charts/guardian`):
#   1. Realm templates in charts/guardian/files/realms/ stay byte-identical to
#      keycloak/realms/.
#   2. `helm lint --strict` passes across standalone, brokered, profiles,
#      ClusterIssuer/Issuer, Ingress, cloudflared, and existingSecret modes.
#   3. `helm template` renders valid YAML and valid Keycloak realm JSON with
#      `_comment*` stripped, `forceExpiredPasswordChange(0)` dropped on uk-mod,
#      and only client-secret placeholders remaining for Keycloak's initContainer.
#   4. Required values (`hostname`, `tls.issuerRef.name`, credential) fail fast
#      when omitted.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELM_IMAGE="alpine/helm:3.17.3@sha256:d899e6316789fec04ee95300a18e454b7942539cbb3d89bde3e0655d6ca2e895"
PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:e123d49d13f666b842ae2b925bf30703910481c67c89edc0a6b42e09d2b2168d}"

helm_cmd() {
  docker run --rm -v "${REPO}:/repo:ro" -w /repo "$HELM_IMAGE" "$@"
}

for mode in standalone brokered; do
  if ! cmp -s "${REPO}/keycloak/realms/${mode}.json" "${REPO}/charts/guardian/files/realms/${mode}.json"; then
    echo "FAIL: charts/guardian/files/realms/${mode}.json drifted from keycloak/realms/${mode}.json" >&2
    exit 1
  fi
done
echo "helm-check: realm template parity ok"

helm_cmd lint --strict charts/guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=letsencrypt-prod \
  --set secrets.guardianCredentialExistingSecret=guardian-credential

helm_cmd lint --strict charts/guardian \
  --set hostname=guardian.example.gov \
  --set hostIp=192.0.2.10 \
  --set tls.issuerRef.name=corp-ca \
  --set tls.issuerRef.kind=Issuer \
  --set tls.embedEdgeCaForOtlp=true \
  --set profile=uk-mod \
  --set mode=brokered \
  --set brokered.idpIssuer=https://idp.example.gov \
  --set brokered.idpAuthUrl=https://idp.example.gov/auth \
  --set brokered.idpTokenUrl=https://idp.example.gov/token \
  --set brokered.idpJwksUrl=https://idp.example.gov/jwks \
  --set brokered.idpClientId=guardian \
  --set brokered.idpClientSecret=secret \
  --set secrets.guardianCredentialExistingSecret=guardian-credential \
  --set secrets.existingSecret=precreated-secrets \
  --set ingress.enabled=true \
  --set ingress.annotateIssuer=true \
  --set cloudflared.enabled=true \
  --set cloudflared.tokenExistingSecret=cf-token

# Render uk-mod standalone and brokered au-ism and inspect the rendered YAML + realm JSON.
rendered_standalone="$(helm_cmd template guardian charts/guardian --namespace guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=letsencrypt-prod \
  --set profile=uk-mod \
  --set secrets.guardianCredentialExistingSecret=guardian-credential)"

printf '%s\n' "$rendered_standalone" | docker run --rm -i "$PY_IMAGE" python3 -c '
import json, re, sys

raw = sys.stdin.read()
for needle in ("kind: Certificate", "kind: Issuer", "kind: NetworkPolicy", "letsencrypt-prod"):
    assert needle in raw, f"missing {needle} in rendered chart"

m = re.search(r"  standalone\.json: \|\n((?:    .*\n)+)", raw)
assert m, "standalone.json missing from keycloak realm ConfigMap"
realm_str = "\n".join(line[4:] for line in m.group(1).splitlines())
realm = json.loads(realm_str)
assert realm["realm"] == "guardian"
assert "forceExpiredPasswordChange(0)" not in realm.get("passwordPolicy", ""), "uk-mod kept forceExpiredPasswordChange(0)"
assert realm["attributes"]["guardianLoginBannerTitle"] == "Official UK Government System"

def no_comments(node):
    if isinstance(node, dict):
        for k, v in node.items():
            assert not k.startswith("_comment"), f"_comment key survived: {k}"
            no_comments(v)
    elif isinstance(node, list):
        for v in node:
            no_comments(v)

no_comments(realm)
remaining = set(re.findall(r"\$\{[A-Z0-9_]+\}", realm_str))
expected = {
    "${KC_APP_CLIENT_SECRET}",
    "${KC_ACCOUNTS_CLIENT_SECRET}",
    "${KC_AUDIT_CLIENT_SECRET}",
    "${KC_SERVICE_ACCOUNTS_CLIENT_SECRET}",
}
assert remaining == expected, f"unexpected placeholders: {remaining}"
print("helm-check: standalone uk-mod template and realm JSON ok")
'

rendered_brokered="$(helm_cmd template guardian charts/guardian --namespace guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=corp-ca \
  --set tls.issuerRef.kind=Issuer \
  --set profile=au-ism \
  --set mode=brokered \
  --set brokered.idpIssuer=https://idp.example.gov \
  --set brokered.idpAuthUrl=https://idp.example.gov/auth \
  --set brokered.idpTokenUrl=https://idp.example.gov/token \
  --set brokered.idpJwksUrl=https://idp.example.gov/jwks \
  --set brokered.idpClientId=guardian \
  --set brokered.idpClientSecret=secret \
  --set secrets.guardianCredentialExistingSecret=guardian-credential)"

printf '%s\n' "$rendered_brokered" | docker run --rm -i "$PY_IMAGE" python3 -c '
import json, re, sys

raw = sys.stdin.read()
assert "kind: Issuer" in raw and "corp-ca" in raw
m = re.search(r"  brokered\.json: \|\n((?:    .*\n)+)", raw)
assert m, "brokered.json missing from keycloak realm ConfigMap"
realm_str = "\n".join(line[4:] for line in m.group(1).splitlines())
realm = json.loads(realm_str)
assert realm["attributes"]["guardianLoginBannerTitle"] == "Australian Government Information System"
remaining = set(re.findall(r"\$\{[A-Z0-9_]+\}", realm_str))
expected = {
    "${KC_APP_CLIENT_SECRET}",
    "${KC_ACCOUNTS_CLIENT_SECRET}",
    "${KC_AUDIT_CLIENT_SECRET}",
    "${KC_SERVICE_ACCOUNTS_CLIENT_SECRET}",
    "${AGENCY_IDP_CLIENT_SECRET}",
}
assert remaining == expected, f"unexpected brokered placeholders: {remaining}"
print("helm-check: brokered au-ism template and realm JSON ok")
'

# Negative validation checks: missing required settings must fail fast.
if helm_cmd template guardian charts/guardian --set tls.issuerRef.name=x --set secrets.guardianCredentialExistingSecret=y >/dev/null 2>&1; then
  echo "FAIL: chart rendered without hostname" >&2
  exit 1
fi
if helm_cmd template guardian charts/guardian --set hostname=g.example --set secrets.guardianCredentialExistingSecret=y >/dev/null 2>&1; then
  echo "FAIL: chart rendered without tls.issuerRef.name" >&2
  exit 1
fi
if helm_cmd template guardian charts/guardian --set hostname=g.example --set tls.issuerRef.name=x >/dev/null 2>&1; then
  echo "FAIL: chart rendered without guardian credential" >&2
  exit 1
fi
echo "helm-check: required-value guards ok"
