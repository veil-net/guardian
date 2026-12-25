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
            for vm in re.finditer(r"        - name: ([a-z0-9-]+)\n          secret:\n(?:            .*(?:\n|\Z))*", doc):
                vname, block = vm.group(1), vm.group(0)
                if vname in public_ca_vols:
                    continue
                assert "defaultMode: 0440" in block, f"{kind} {comp} secret volume {vname} must use defaultMode: 0440"
                has_0440 = True
                for im in re.finditer(r"\bmode:\s*(\S+)", block):
                    tok = im.group(1)
                    if re.fullmatch(r"0[oO][0-7]+", tok):
                        mode_val = int(tok, 8)
                    elif re.fullmatch(r"0[xX][0-9a-fA-F]+", tok):
                        mode_val = int(tok, 16)
                    elif re.fullmatch(r"0[0-7]+", tok):
                        mode_val = int(tok, 8)
                    elif re.fullmatch(r"[0-9]+", tok):
                        mode_val = int(tok, 10)
                    else:
                        raise AssertionError(
                            f"{kind} {comp} secret volume {vname} has unrecognized mode {tok!r}"
                        )
                    assert (mode_val & ~0o440) == 0, (
                        f"{kind} {comp} secret volume {vname} widens mode to {tok} (0o{mode_val:o})"
                    )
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
                    m_pt = re.search(r"(?ms)^  policyTypes:\n(.*?)(?=^  \S|\Z)", doc)
                    assert m_pt, "cloudflared NetworkPolicy missing policyTypes"
                    policy_types = set(re.findall(r"(?m)^    - (\S+)\s*$", m_pt.group(1)))
                    assert {"Ingress", "Egress"}.issubset(policy_types), (
                        f"cloudflared NetworkPolicy policyTypes must include Ingress and Egress, got {sorted(policy_types)}"
                    )
                    assert re.search(r"^  ingress:\s*\[\]", doc, re.M), "cloudflared NetworkPolicy must set ingress: []"
                    m_eg = re.search(r"(?ms)^  egress:\n(.*?)(?=^\S|\Z)", doc)
                    assert m_eg, "cloudflared NetworkPolicy missing egress section"
                    split_rules = re.split(r"(?m)^    -(?:[ \t]+|\n|\Z)", m_eg.group(1))
                    preamble = split_rules[0]
                    assert not any(
                        line.strip() and not line.strip().startswith("#")
                        for line in preamble.splitlines()
                    ), f"cloudflared NetworkPolicy egress has unexpected preamble: {preamble!r}"
                    rules = split_rules[1:]
                    assert rules, "cloudflared NetworkPolicy has empty egress section"
                    for r in rules:
                        r_lines = r.splitlines()
                        to_key_matches = []
                        port_key_matches = []
                        for line_idx, line in enumerate(r_lines):
                            stripped = line.strip()
                            if not stripped or stripped.startswith("#"):
                                continue
                            indent = len(line) - len(line.lstrip(" "))
                            if indent > 6:
                                continue
                            if line_idx > 0 and (
                                stripped.startswith("- ") or stripped == "-"
                            ):
                                continue
                            assert not re.match(r"^\?(?:\s|$)", stripped), (
                                f"cloudflared NetworkPolicy egress rule must not use explicit YAML key syntax: {stripped!r}"
                            )
                            m_key = re.match(
                                r"^(?:\"([^\"]*)\"|'([^']*)'|([^:\s]+))[ \t]*:[ \t]*(.*?)[ \t]*$",
                                stripped,
                            )
                            assert m_key, (
                                f"cloudflared NetworkPolicy egress rule has unexpected line: {stripped!r}"
                            )
                            key = (
                                m_key.group(1)
                                if m_key.group(1) is not None
                                else (
                                    m_key.group(2)
                                    if m_key.group(2) is not None
                                    else m_key.group(3)
                                )
                            )
                            assert key in ("to", "ports"), (
                                f"cloudflared NetworkPolicy egress rule has unexpected key {key!r}: {stripped!r}"
                            )
                            if key == "to":
                                to_key_matches.append((line_idx, m_key.group(4)))
                            elif key == "ports":
                                port_key_matches.append((line_idx, m_key.group(4)))
                        assert len(to_key_matches) <= 1, (
                            f"cloudflared NetworkPolicy egress rule must define at most 1 to: key, found {len(to_key_matches)}"
                        )
                        assert len(port_key_matches) == 1, (
                            f"cloudflared NetworkPolicy egress rule must define exactly 1 ports: key, found {len(port_key_matches)}"
                        )
                        port_line_idx, raw_inline_ports = port_key_matches[0]
                        inline_ports = raw_inline_ports.split("#", 1)[0].strip()
                        assert not inline_ports, (
                            f"cloudflared NetworkPolicy egress rule ports must be a non-empty YAML list, got {inline_ports!r}"
                        )
                        body_lines = []
                        for line in r_lines[port_line_idx + 1:]:
                            stripped = line.strip()
                            if not stripped or stripped.startswith("#"):
                                continue
                            indent = len(line) - len(line.lstrip(" "))
                            if indent <= 6 and not (
                                stripped.startswith("- ") or stripped == "-"
                            ):
                                break
                            body_lines.append((indent, stripped))
                        assert body_lines, (
                            "cloudflared NetworkPolicy egress rule has empty ports:"
                        )
                        first_indent, first_text = body_lines[0]
                        assert first_indent >= 6 and (
                            first_text.startswith("- ") or first_text == "-"
                        ), (
                            f"cloudflared NetworkPolicy egress rule ports must be a YAML list, got {first_text!r}"
                        )
                        port_entries = []
                        cur = None
                        for indent, text in body_lines:
                            if indent == first_indent and (
                                text.startswith("- ") or text == "-"
                            ):
                                cur = (
                                    [text[2:].strip()]
                                    if text.startswith("- ") and text[2:].strip()
                                    else []
                                )
                                port_entries.append(cur)
                            elif cur is not None and indent > first_indent:
                                cur.append(text)
                            else:
                                raise AssertionError(
                                    f"cloudflared NetworkPolicy egress rule has unexpected ports line: {text!r}"
                                )
                        assert port_entries, (
                            "cloudflared NetworkPolicy egress rule has empty ports:"
                        )
                        for entry in port_entries:
                            has_numeric_port = False
                            for kv in entry:
                                kv_clean = kv.split("#", 1)[0].strip()
                                if not kv_clean:
                                    continue
                                assert not kv_clean.startswith("?"), (
                                    f"cloudflared NetworkPolicy egress rule port entry must not use explicit YAML key syntax: {kv_clean!r}"
                                )
                                m_kv = re.match(
                                    r"^(?:\"([^\"]*)\"|'([^']*)'|([^:\s]+))\s*:\s*(.*)$",
                                    kv_clean,
                                )
                                assert m_kv, (
                                    f"cloudflared NetworkPolicy egress rule has invalid port entry line: {kv_clean!r}"
                                )
                                key = (
                                    m_kv.group(1)
                                    if m_kv.group(1) is not None
                                    else (
                                        m_kv.group(2)
                                        if m_kv.group(2) is not None
                                        else m_kv.group(3)
                                    )
                                )
                                assert key in ("protocol", "port"), (
                                    f"cloudflared NetworkPolicy egress rule port entry key not allowed: {key!r}"
                                )
                                if key == "port":
                                    val = m_kv.group(4).strip()
                                    assert (
                                        re.fullmatch(r"\d+", val)
                                        and 1 <= int(val) <= 65535
                                    ), (
                                        f"cloudflared NetworkPolicy egress rule port must be numeric 1..65535, got {val!r}"
                                    )
                                    has_numeric_port = True
                            assert has_numeric_port, (
                                f"cloudflared NetworkPolicy egress rule port entry missing explicit numeric port: {entry!r}"
                            )
                    rules_8444 = [r for r in rules if re.search(r"\bport:\s*8444\b", r)]
                    assert rules_8444, "cloudflared NetworkPolicy must allow egress to caddy on port 8444"
                    for r in rules_8444:
                        assert re.search(r"(?m)^(?:      )?to:", r), (
                            "cloudflared NetworkPolicy port 8444 rule must specify to:"
                        )
                        assert "ipBlock:" not in r and "namespaceSelector:" not in r, (
                            "cloudflared NetworkPolicy port 8444 rule must select caddy podSelector only"
                        )
                        m_to = re.search(r"(?ms)^(?:      )?to:\n(.*?)(?=^(?:      )?ports:|\Z)", r)
                        to_peers = re.split(r"(?m)^        - ", m_to.group(1))[1:] if m_to else []
                        assert to_peers and all(
                            peer.startswith("podSelector:")
                            and re.findall(r"app\.kubernetes\.io/component:\s*(\S+)", peer) == ["caddy"]
                            for peer in to_peers
                        ), "cloudflared NetworkPolicy port 8444 rule must select caddy only"
                    req_v4_except = {
                        "10.0.0.0/8",
                        "172.16.0.0/12",
                        "192.168.0.0/16",
                        "169.254.0.0/16",
                        "100.64.0.0/10",
                        "127.0.0.0/8",
                    }
                    req_v6_except = {"fc00::/7", "fe80::/10", "::1/128"}
                    for p in ("443", "7844"):
                        port_rules = [r for r in rules if re.search(rf"\bport:\s*{p}\b", r)]
                        assert port_rules, f"cloudflared NetworkPolicy missing egress rule for port {p}"
                        for r in port_rules:
                            assert re.search(r"(?m)^(?:      )?to:", r), (
                                f"cloudflared NetworkPolicy egress on port {p} must restrict destination with to:/ipBlock"
                            )
                            assert "podSelector:" not in r and "namespaceSelector:" not in r, (
                                f"cloudflared NetworkPolicy egress on port {p} must use ipBlock peers exclusively"
                            )
                            m_to = re.search(r"(?ms)^(?:      )?to:\n(.*?)(?=^(?:      )?ports:|\Z)", r)
                            to_peers = re.split(r"(?m)^        - ", m_to.group(1))[1:] if m_to else []
                            assert to_peers, f"cloudflared NetworkPolicy egress on port {p} has empty to:"
                            for peer in to_peers:
                                assert peer.startswith("ipBlock:"), (
                                    f"cloudflared NetworkPolicy egress on port {p} must use ipBlock peers exclusively"
                                )
                                m_cidr = re.search(r"(?m)^\s+cidr:\s*(\S+)", peer)
                                assert m_cidr, f"cloudflared NetworkPolicy ipBlock missing cidr on port {p}"
                                cidr = m_cidr.group(1)
                                m_ex = re.search(r"(?ms)^\s+except:\n((?:\s+- \S+\n?)*)", peer)
                                excepts = set(re.findall(r"(?m)^\s+- (\S+)", m_ex.group(1))) if m_ex else set()
                                req_except = req_v6_except if ":" in cidr else req_v4_except
                                missing = req_except - excepts
                                assert not missing, (
                                    f"cloudflared NetworkPolicy port {p} ipBlock {cidr} missing except CIDRs: {sorted(missing)}"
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

# 6. Negative self-tests for cloudflared NetworkPolicy ports parser.
edge_raw = open("/out/edge.yaml", encoding="utf-8").read()
target_ports_block = (
    "      ports:\n"
    "        - protocol: TCP\n"
    "          port: 7844\n"
    "        - protocol: TCP\n"
    "          port: 443\n"
)
bad_ports_cases = [
    (
        "bare dash at indent 6 with trailing endPort",
        "      ports:\n"
        "      - protocol: TCP\n"
        "        port: 7844\n"
        "      -\n"
        "        protocol: TCP\n"
        "        port: 443\n"
        "        endPort: 65535\n",
    ),
    (
        "bare dash as first item with endPort",
        "      ports:\n"
        "      -\n"
        "        protocol: TCP\n"
        "        port: 7844\n"
        "        endPort: 65535\n"
        "      - protocol: TCP\n"
        "        port: 443\n",
    ),
    (
        "double-quoted endPort key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "          \"endPort\": 65535\n",
    ),
    (
        "single-quoted endPort key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "          'endPort': 65535\n",
    ),
    (
        "explicit YAML key syntax",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "          ? endPort\n"
        "          : 65535\n",
    ),
    (
        "duplicate ports key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 22\n"
        "          endPort: 65535\n",
    ),
    (
        "duplicate double-quoted ports key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      \"ports\":\n"
        "        - protocol: TCP\n"
        "          port: 22\n"
        "          endPort: 65535\n",
    ),
    (
        "escaped double-quoted ports key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      \"\\u0070orts\":\n"
        "        - protocol: TCP\n"
        "          port: 22\n"
        "          endPort: 65535\n",
    ),
    (
        "YAML-tagged ports key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      !!str ports:\n"
        "        - protocol: TCP\n"
        "          port: 22\n"
        "          endPort: 65535\n",
    ),
    (
        "anchored ports key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      &p ports:\n"
        "        - protocol: TCP\n"
        "          port: 22\n"
        "          endPort: 65535\n",
    ),
    (
        "YAML merge key",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      <<: *open_ports\n",
    ),
    (
        "bare dash egress rule appended",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    -\n"
        "      to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n",
    ),
    (
        "duplicate to key after ports overriding except CIDRs",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "      to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n",
    ),
]
assert edge_raw.count(target_ports_block) == 1, "expected unique cloudflared 7844/443 ports block in edge.yaml"
unrejected = []
for label, replacement in bad_ports_cases:
    mutated = edge_raw.replace(target_ports_block, replacement, 1)
    assert mutated != edge_raw
    try:
        check_security_invariants(mutated, require_cloudflared=True)
    except AssertionError:
        pass
    else:
        unrejected.append(label)
assert not unrejected, f"ports parser failed to reject: {unrejected}"
print("helm-check: cloudflared NetworkPolicy ports parser negative self-tests ok")
PY
