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
HELM_IMAGE="alpine/helm:4.3.3@sha256:7a67b35df96f2ebc295072d4748a82853224c8ea70eed5aaddc107482d0589ba"
PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f}"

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
import base64, json, re, sys

raw = sys.stdin.read()
for needle in ("kind: Certificate", "kind: Issuer", "kind: NetworkPolicy", "letsencrypt-prod", "hba_file=/etc/postgresql/k8s/pg_hba.conf", "digital signature", "helm.sh/resource-policy"):
    assert needle in raw, f"missing {needle} in rendered chart"
assert "defaultMode: 0400" not in raw, "Secret volume used 0400 (unreadable by non-root pods)"
assert "pg_isready" not in raw, "pg_isready probe floods AU-9 pgaudit logs"
assert "subPath: guardian_credential" not in raw, "nested subPath inside read-only /run/secrets causes EROFS"

# Every rendered workload component must have a matching NetworkPolicy, and
# every sensitive Secret volume (non-public-CA) must use defaultMode: 0440.
public_ca_vols = {"internal-ca", "otlp-ca", "origin-ca"}
workload_components = set()
netpol_components = set()
for doc in raw.split("\n---\n"):
    m_kind = re.search(r"^kind:\s*(\S+)", doc, re.M)
    if not m_kind:
        continue
    kind = m_kind.group(1)
    if kind in ("Deployment", "StatefulSet"):
        m_comp = re.search(r"app\.kubernetes\.io/component:\s*(\S+)", doc)
        if m_comp:
            workload_components.add(m_comp.group(1))
        for vm in re.finditer(r"        - name: ([a-z0-9-]+)\n          secret:\n(?:            .*\n)*", doc):
            vname, block = vm.group(1), vm.group(0)
            if vname in public_ca_vols:
                continue
            assert "defaultMode: 0440" in block, f"{kind} {m_comp and m_comp.group(1)} secret volume {vname} must use defaultMode: 0440"
    elif kind == "NetworkPolicy":
        m_comp = re.search(r"app\.kubernetes\.io/component:\s*(\S+)", doc)
        if m_comp:
            netpol_components.add(m_comp.group(1))
missing_np = workload_components - netpol_components
assert not missing_np, f"workload components missing NetworkPolicy: {sorted(missing_np)}"

# guardian_seal_key must decode to exact 32-byte AES-256-GCM key.
m_key = re.search(r"  guardian_seal_key: \"([^\"]+)\"", raw)
assert m_key, "guardian_seal_key missing"
assert len(base64.b64decode(m_key.group(1))) == 32, "guardian_seal_key did not decode to 32 bytes"

m = re.search(r"  standalone\.json: \|\n((?:    .*\n)+)", raw)
assert m, "standalone.json missing from keycloak realm ConfigMap"
realm_str = "\n".join(line[4:] for line in m.group(1).splitlines())
realm = json.loads(realm_str)
assert realm["realm"] == "guardian"
assert "forceExpiredPasswordChange(0)" not in realm.get("passwordPolicy", ""), "uk-mod kept forceExpiredPasswordChange(0)"
assert realm["attributes"]["guardianLoginBannerTitle"] == "Official UK Government System"
admin_cli = next((c for c in realm.get("clients", []) if c.get("clientId") == "admin-cli"), None)
assert admin_cli is not None, "standalone.json must explicitly override built-in admin-cli"
assert admin_cli.get("enabled") is False, "admin-cli must be disabled in realm guardian"
assert admin_cli.get("directAccessGrantsEnabled") is False, "admin-cli must disable direct access grants"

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

# Verify boolean loginBanner.enabled=false/true, ingress.annotateIssuer Certificate
# de-duplication, cloudflared tunnel isolation, and long release name <= 63 chars.
rendered_edge="$(helm_cmd template a-long-guardian-release-name-exceeding-44-chars-123 charts/guardian --namespace guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=corp-ca \
  --set tls.embedEdgeCaForOtlp=true \
  --set loginBanner.enabled=false \
  --set ingress.enabled=true \
  --set ingress.annotateIssuer=true \
  --set cloudflared.enabled=true \
  --set cloudflared.tokenExistingSecret=cf-token \
  --set-string 'workloadAnnotations.reloader\.stakater\.com/auto=true' \
  --set-string 'podAnnotations.example\.com/audit=true' \
  --set secrets.guardianCredentialExistingSecret=guardian-credential)"

printf '%s\n' "$rendered_edge" | docker run --rm -i "$PY_IMAGE" python3 -c '
import json, re, sys

raw = sys.stdin.read()
assert "name: GUARDIAN_LOGIN_BANNER\n              value: \"off\"" in raw, "boolean loginBanner.enabled=false was ignored"
assert "name: GUARDIAN_OTLP_CA_FILE\n              value: \"\"" in raw, "GUARDIAN_OTLP_CA_FILE must be empty when cloudflared is enabled"
for doc in raw.split("\n---\n"):
    if "kind: Certificate\n" in doc:
        assert "-edge-tls\n" not in doc, "edge Certificate collided with ingress.annotateIssuer=true"
    if "kind: StatefulSet\n" in doc:
        ms = re.search(r"^  name: ([a-z0-9-]+)$", doc, re.M)
        assert ms and len(ms.group(1)) <= 52, f"StatefulSet name > 52 chars (controller-revision-hash limit): {ms and ms.group(1)}"
assert "name: caddy-tunnel\n" in raw, "cloudflared tunnel must use dedicated ClusterIP caddy-tunnel Service"
assert raw.count("reloader.stakater.com/auto: \"true\"") == 8, "workloadAnnotations must render on all 8 workloads"
assert raw.count("example.com/audit: \"true\"") == 8, "podAnnotations must render on all 8 workloads"
for m_name in re.finditer(r"^  name: ([a-z0-9-]+)$", raw, re.M):
    assert len(m_name.group(1)) <= 63, f"K8s metadata.name > 63 chars: {m_name.group(1)}"

public_ca_vols = {"internal-ca", "otlp-ca", "origin-ca"}
workload_components = set()
netpol_components = set()
for doc in raw.split("\n---\n"):
    m_kind = re.search(r"^kind:\s*(\S+)", doc, re.M)
    if not m_kind:
        continue
    kind = m_kind.group(1)
    if kind in ("Deployment", "StatefulSet"):
        m_comp = re.search(r"app\.kubernetes\.io/component:\s*(\S+)", doc)
        if m_comp:
            workload_components.add(m_comp.group(1))
        for vm in re.finditer(r"        - name: ([a-z0-9-]+)\n          secret:\n(?:            .*\n)*", doc):
            vname, block = vm.group(1), vm.group(0)
            if vname in public_ca_vols:
                continue
            assert "defaultMode: 0440" in block, f"{kind} {m_comp and m_comp.group(1)} secret volume {vname} must use defaultMode: 0440"
    elif kind == "NetworkPolicy":
        m_comp = re.search(r"app\.kubernetes\.io/component:\s*(\S+)", doc)
        if m_comp:
            netpol_components.add(m_comp.group(1))
assert "cloudflared" in workload_components, "cloudflared Deployment missing from edge-case render"
missing_np = workload_components - netpol_components
assert not missing_np, f"workload components missing NetworkPolicy: {sorted(missing_np)}"
assert "defaultMode: 0400" not in raw, "Secret volume used 0400 (unreadable by non-root pods)"

m = re.search(r"  standalone\.json: \|\n((?:    .*\n)+)", raw)
assert m, "standalone.json missing"
realm = json.loads("\n".join(line[4:] for line in m.group(1).splitlines()))
assert realm["attributes"]["guardianLoginBannerTitle"] == "", "banner title stayed populated when loginBanner.enabled=false"
print("helm-check: edge-case matrix (bool banner, ingress-shim, cloudflared isolation, annotations, name limits) ok")
'

# Boolean loginBanner.enabled=true and null (profile default) must both render cleanly.
helm_cmd template guardian charts/guardian --namespace guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=letsencrypt-prod \
  --set loginBanner.enabled=true \
  --set secrets.guardianCredentialExistingSecret=guardian-credential >/dev/null
rendered_null_banner="$(helm_cmd template guardian charts/guardian --namespace guardian \
  --set hostname=guardian.example.gov \
  --set tls.issuerRef.name=letsencrypt-prod \
  --set loginBanner.enabled=null \
  --set secrets.guardianCredentialExistingSecret=guardian-credential)"
awk '/name: GUARDIAN_LOGIN_BANNER$/{getline; if ($0 ~ /value: "on"/) ok=1} END{exit !ok}' <<< "$rendered_null_banner"
echo "helm-check: boolean loginBanner.enabled=true and null fallback ok"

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
admin_cli = next((c for c in realm.get("clients", []) if c.get("clientId") == "admin-cli"), None)
assert admin_cli is not None, "brokered.json must explicitly override built-in admin-cli"
assert admin_cli.get("enabled") is False, "admin-cli must be disabled in realm guardian"
assert admin_cli.get("directAccessGrantsEnabled") is False, "admin-cli must disable direct access grants"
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

# 6. IPv4 and IPv6 literal hostnames must go into ipAddresses (never dnsNames)
#    and deduplicate cleanly against hostIp.
for ip_case in "203.0.113.10" "2001:db8::1"; do
  rendered="$(helm_cmd template guardian charts/guardian \
    --set "hostname=${ip_case}" \
    --set "hostIp=${ip_case}" \
    --set tls.issuerRef.name=internal-ca \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    -s templates/cert-manager.yaml)"
  edge_cert="$(printf '%s\n' "$rendered" | awk '/name: guardian-edge-tls/{flag=1} /^---$/ && flag{exit} flag')"
  if grep -q 'dnsNames:' <<<"$edge_cert"; then
    echo "FAIL: IP hostname ${ip_case} was emitted in dnsNames" >&2
    exit 1
  fi
  ip_count="$(grep -cF "\"${ip_case}\"" <<<"$edge_cert" || true)"
  # Expect 2 occurrences: commonName + deduplicated single ipAddresses entry.
  if [ "$ip_count" -ne 2 ]; then
    echo "FAIL: IP hostname ${ip_case} expected 2 occurrences (commonName + 1 ipAddresses), got ${ip_count}" >&2
    exit 1
  fi
done
echo "helm-check: IPv4/IPv6 edge certificate SANs ok"
