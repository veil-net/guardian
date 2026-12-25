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
#   5. Every rendered workload component has a matching NetworkPolicy, and every
#      sensitive (non-CA) Secret volume uses defaultMode: 0440.
#   6. IPv4 and IPv6 literal hostnames go into ipAddresses (never dnsNames) and
#      deduplicate cleanly against hostIp.
#
# Batched into one alpine/helm container and one python:3.13-slim container
# passing rendered manifests through a temporary directory.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELM_IMAGE="alpine/helm:4.3.3@sha256:7a67b35df96f2ebc295072d4748a82853224c8ea70eed5aaddc107482d0589ba"
PY_IMAGE="${PY_IMAGE:-python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

for mode in standalone brokered; do
  if ! cmp -s "${REPO}/keycloak/realms/${mode}.json" "${REPO}/charts/guardian/files/realms/${mode}.json"; then
    echo "FAIL: charts/guardian/files/realms/${mode}.json drifted from keycloak/realms/${mode}.json" >&2
    exit 1
  fi
done
echo "helm-check: realm template parity ok"

docker run --rm -v "${REPO}:/repo:ro" -v "${WORK}:/out" -w /repo --entrypoint sh "$HELM_IMAGE" -ec '
  helm lint --strict charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set secrets.guardianCredentialExistingSecret=guardian-credential

  helm lint --strict charts/guardian \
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

  helm template guardian charts/guardian --namespace guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set profile=uk-mod \
    --set keycloak.bootstrapAdminUsername=custom-kc-admin \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    > /out/standalone.yaml

  helm template a-long-guardian-release-name-exceeding-44-chars-123 charts/guardian --namespace guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=corp-ca \
    --set tls.embedEdgeCaForOtlp=true \
    --set loginBanner.enabled=false \
    --set ingress.enabled=true \
    --set ingress.annotateIssuer=true \
    --set cloudflared.enabled=true \
    --set cloudflared.tokenExistingSecret=cf-token \
    --set-string "workloadAnnotations.reloader\\.stakater\\.com/auto=true" \
    --set-string "podAnnotations.example\\.com/audit=true" \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    > /out/edge.yaml

  helm template guardian charts/guardian --namespace guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set loginBanner.enabled=true \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    > /dev/null

  helm template guardian charts/guardian --namespace guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set loginBanner.enabled=null \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    > /out/null-banner.yaml

  helm template guardian charts/guardian --namespace guardian \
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
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    > /out/brokered.yaml

  # Negative validation checks: missing required settings must fail fast.
  if helm template guardian charts/guardian --set tls.issuerRef.name=x --set secrets.guardianCredentialExistingSecret=y >/dev/null 2>&1; then
    echo "FAIL: chart rendered without hostname" >&2
    exit 1
  fi
  if helm template guardian charts/guardian --set hostname=g.example --set secrets.guardianCredentialExistingSecret=y >/dev/null 2>&1; then
    echo "FAIL: chart rendered without tls.issuerRef.name" >&2
    exit 1
  fi
  if helm template guardian charts/guardian --set hostname=g.example --set tls.issuerRef.name=x >/dev/null 2>&1; then
    echo "FAIL: chart rendered without guardian credential" >&2
    exit 1
  fi
  echo "helm-check: required-value guards ok"

  helm template guardian charts/guardian \
    --set hostname=203.0.113.10 \
    --set hostIp=203.0.113.10 \
    --set tls.issuerRef.name=internal-ca \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    -s templates/cert-manager.yaml > /out/ip-v4.yaml

  helm template guardian charts/guardian \
    --set hostname=2001:db8::1 \
    --set hostIp=2001:db8::1 \
    --set tls.issuerRef.name=internal-ca \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    -s templates/cert-manager.yaml > /out/ip-v6.yaml
'

docker run --rm -i -v "${WORK}:/out:ro" "$PY_IMAGE" python3 - <<'PY'
import base64, json, re

public_ca_vols = {"internal-ca", "otlp-ca", "origin-ca"}


def check_security_invariants(raw, require_cloudflared=False):
    assert "defaultMode: 0400" not in raw, "Secret volume used 0400 (unreadable by non-root pods)"
    workload_components = set()
    netpol_components = set()
    for doc in raw.split("\n---\n"):
        m_kind = re.search(r"^kind:\s*(\S+)", doc, re.M)
        if not m_kind:
            continue
        kind = m_kind.group(1)
        if kind in ("Deployment", "StatefulSet"):
            m_comp = re.search(r"app\.kubernetes\.io/component:\s*(\S+)", doc)
            comp = m_comp.group(1) if m_comp else None
            if comp:
                workload_components.add(comp)
            has_0440 = False
            for vm in re.finditer(r"        - name: ([a-z0-9-]+)\n          secret:\n(?:            .*\n)*", doc):
                vname, block = vm.group(1), vm.group(0)
                if vname in public_ca_vols:
                    continue
                assert "defaultMode: 0440" in block, f"{kind} {comp} secret volume {vname} must use defaultMode: 0440"
                has_0440 = True
                for im in re.finditer(r"mode:\s*(0[0-7]+|[0-9]+)", block):
                    mode_val = int(im.group(1), 8) if im.group(1).startswith("0") else int(im.group(1))
                    assert mode_val <= 0o440, f"{kind} {comp} secret volume {vname} widens mode to {im.group(1)}"
            if has_0440:
                m_rag = re.search(r"\brunAsGroup:\s*(\d+)", doc)
                m_fsg = re.search(r"\bfsGroup:\s*(\d+)", doc)
                assert m_rag and m_fsg and m_rag.group(1) == m_fsg.group(1), (
                    f"{kind} {comp} mounts 0440 secret volume but fsGroup ({m_fsg and m_fsg.group(1)}) != runAsGroup ({m_rag and m_rag.group(1)})"
                )
        elif kind == "NetworkPolicy":
            m_sel = re.search(r"(?ms)^  podSelector:\n    matchLabels:\n(.*?)(?=^  \S|\Z)", doc)
            m_comp = re.search(r"app\.kubernetes\.io/component:\s*(\S+)", m_sel.group(1)) if m_sel else None
            if m_comp:
                comp = m_comp.group(1)
                netpol_components.add(comp)
                if comp == "cloudflared":
                    assert re.search(r"^  ingress:\s*\[\]", doc, re.M), "cloudflared NetworkPolicy must set ingress: []"
                    m_eg = re.search(r"(?ms)^  egress:\n(.*?)(?=^\S|\Z)", doc)
                    assert m_eg, "cloudflared NetworkPolicy missing egress section"
                    rules = re.split(r"(?m)^    - ", m_eg.group(1))[1:]
                    has_caddy_8444 = any(
                        "app.kubernetes.io/component: caddy" in r and re.search(r"\bport:\s*8444\b", r)
                        for r in rules
                    )
                    assert has_caddy_8444, "cloudflared NetworkPolicy must allow egress to caddy on port 8444"
                    for p in ("443", "7844"):
                        port_rules = [r for r in rules if re.search(rf"\bport:\s*{p}\b", r)]
                        assert port_rules, f"cloudflared NetworkPolicy missing egress rule for port {p}"
                        assert all("to:" in r and "ipBlock:" in r for r in port_rules), (
                            f"cloudflared NetworkPolicy egress on port {p} must restrict destination with to:/ipBlock"
                        )
    if require_cloudflared:
        assert "cloudflared" in workload_components, "cloudflared Deployment missing from edge-case render"
    missing_np = workload_components - netpol_components
    assert not missing_np, f"workload components missing NetworkPolicy: {sorted(missing_np)}"


def no_comments(node):
    if isinstance(node, dict):
        for k, v in node.items():
            assert not k.startswith("_comment"), f"_comment key survived: {k}"
            no_comments(v)
    elif isinstance(node, list):
        for v in node:
            no_comments(v)


# 1. Standalone uk-mod render and realm JSON.
raw = open("/out/standalone.yaml", encoding="utf-8").read()
for needle in ("kind: Certificate", "kind: Issuer", "kind: NetworkPolicy", "letsencrypt-prod", "hba_file=/etc/postgresql/k8s/pg_hba.conf", "digital signature", "helm.sh/resource-policy"):
    assert needle in raw, f"missing {needle} in rendered chart"
assert "pg_isready" not in raw, "pg_isready probe floods AU-9 pgaudit logs"
assert "subPath: guardian_credential" not in raw, "nested subPath inside read-only /run/secrets causes EROFS"
check_security_invariants(raw)

# Custom KC_BOOTSTRAP_ADMIN_USERNAME must propagate to BOTH keycloak and api.
for comp in ("keycloak", "api"):
    comp_docs = [
        d for d in raw.split("\n---\n")
        if re.search(r"^kind:\s*(Deployment|StatefulSet)", d, re.M)
        and re.search(rf"  name: guardian-{comp}$", d, re.M)
    ]
    assert len(comp_docs) == 1, f"expected 1 workload for {comp}, got {len(comp_docs)}"
    assert re.search(r"name: KC_BOOTSTRAP_ADMIN_USERNAME\n\s+value: \"custom-kc-admin\"", comp_docs[0]), (
        f"{comp} missing KC_BOOTSTRAP_ADMIN_USERNAME=custom-kc-admin"
    )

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

# 2. Edge-case matrix (bool banner, ingress-shim, cloudflared isolation, annotations, name limits).
raw = open("/out/edge.yaml", encoding="utf-8").read()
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
check_security_invariants(raw, require_cloudflared=True)
m = re.search(r"  standalone\.json: \|\n((?:    .*\n)+)", raw)
assert m, "standalone.json missing"
realm = json.loads("\n".join(line[4:] for line in m.group(1).splitlines()))
assert realm["attributes"]["guardianLoginBannerTitle"] == "", "banner title stayed populated when loginBanner.enabled=false"
print("helm-check: edge-case matrix (bool banner, ingress-shim, cloudflared isolation, annotations, name limits) ok")

# 3. Boolean loginBanner.enabled=true and null (profile default).
raw = open("/out/null-banner.yaml", encoding="utf-8").read()
assert re.search(r"name: GUARDIAN_LOGIN_BANNER\n\s+value: \"on\"", raw), "null loginBanner.enabled did not fall back to on"
print("helm-check: boolean loginBanner.enabled=true and null fallback ok")

# 4. Brokered au-ism render and realm JSON.
raw = open("/out/brokered.yaml", encoding="utf-8").read()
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

# 5. IPv4 and IPv6 literal hostnames go into ipAddresses (never dnsNames) and deduplicate.
for fname, ip_case in (("/out/ip-v4.yaml", "203.0.113.10"), ("/out/ip-v6.yaml", "2001:db8::1")):
    raw = open(fname, encoding="utf-8").read()
    docs = [d for d in raw.split("\n---\n") if "name: guardian-edge-tls" in d]
    assert docs, f"guardian-edge-tls missing in {fname}"
    edge_cert = docs[0]
    assert "dnsNames:" not in edge_cert, f"IP hostname {ip_case} was emitted in dnsNames"
    ip_count = edge_cert.count(f'"{ip_case}"')
    # Expect 2 occurrences: commonName + deduplicated single ipAddresses entry.
    assert ip_count == 2, f"IP hostname {ip_case} expected 2 occurrences (commonName + 1 ipAddresses), got {ip_count}"
print("helm-check: IPv4/IPv6 edge certificate SANs ok")
PY
