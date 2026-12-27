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
  if helm template guardian charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set loginBanner.enabled=yes >/dev/null 2>&1; then
    echo "FAIL: chart rendered with invalid loginBanner.enabled=yes" >&2
    exit 1
  fi
  if helm template guardian charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set loginBanner.enabled=true \
    --set "loginBanner.title=   " >/dev/null 2>&1; then
    echo "FAIL: chart rendered with whitespace-only loginBanner.title" >&2
    exit 1
  fi
  if helm template guardian charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set mode=brokered \
    --set brokered.idpIssuer=https://idp.example.gov \
    --set brokered.idpAuthUrl=https://idp.example.gov/auth \
    --set brokered.idpTokenUrl=https://idp.example.gov/token \
    --set brokered.idpJwksUrl=https://idp.example.gov/jwks \
    --set brokered.idpClientId=guardian \
    --set brokered.idpClientSecret=secret \
    --set brokered.groupAdmin="" >/dev/null 2>&1; then
    echo "FAIL: chart rendered with empty brokered.groupAdmin" >&2
    exit 1
  fi
  if helm template guardian charts/guardian \
    --set hostname=203.0.113.10 \
    --set tls.issuerRef.name=internal-ca \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set ingress.enabled=true >/dev/null 2>&1; then
    echo "FAIL: chart rendered with IP-literal hostname and ingress.enabled=true" >&2
    exit 1
  fi
  if helm template guardian charts/guardian \
    --set hostname=203.0.113.10 \
    --set tls.issuerRef.name=internal-ca \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set cloudflared.enabled=true \
    --set cloudflared.tokenExistingSecret=cf-token >/dev/null 2>&1; then
    echo "FAIL: chart rendered with IP-literal hostname and cloudflared.enabled=true" >&2
    exit 1
  fi
  if helm template guardian charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set mode=brokered \
    --set brokered.idpIssuer=https://idp.example.gov \
    --set brokered.idpAuthUrl=https://idp.example.gov/auth \
    --set brokered.idpTokenUrl=https://idp.example.gov/token \
    --set brokered.idpJwksUrl=https://idp.example.gov/jwks \
    --set brokered.idpClientId=guardian \
    --set brokered.idpClientSecret=secret \
    --set-string "brokered.idpDisplayName=\${AGENCY_IDP_CLIENT_SECRET}" >/dev/null 2>&1; then
    echo "FAIL: chart rendered with \${AGENCY_IDP_CLIENT_SECRET} in brokered.idpDisplayName" >&2
    exit 1
  fi
  if helm template guardian charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    --set-string "loginBanner.title=\${KC_APP_CLIENT_SECRET}" >/dev/null 2>&1; then
    echo "FAIL: chart rendered with \${KC_APP_CLIENT_SECRET} in loginBanner.title" >&2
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

  helm template guardian charts/guardian \
    --set hostname=guardian.example.gov \
    --set tls.issuerRef.name=letsencrypt-prod \
    --set image.nodeBase=guardian/node-fips:24.24.0 \
    --set secrets.guardianCredentialExistingSecret=guardian-credential \
    -s templates/app.yaml > /out/app-fips.yaml
'

docker run --rm -i -v "${WORK}:/out:ro" -v "${REPO}:/repo:ro" "$PY_IMAGE" python3 - <<'PY'
import base64, json, re

public_ca_vols = {"internal-ca", "otlp-ca", "origin-ca"}


class QuotedStr(str):
    pass


def _strip_inline_comment(s):
    in_single = False
    in_double = False
    i = 0
    while i < len(s):
        ch = s[i]
        if ch == "\\" and in_double:
            i += 2
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if i == 0 or s[i - 1] in (" ", "\t"):
                return s[:i].rstrip(" \t")
        i += 1
    return s.rstrip(" \t")


def _unquote_yaml_key(raw_key):
    assert raw_key, "empty YAML mapping key"
    assert raw_key != "?", "explicit YAML key syntax not allowed"
    assert raw_key != "<<", "YAML merge key '<<' not allowed"
    assert raw_key[0] not in ("&", "*", "!", "?"), f"disallowed YAML key syntax: {raw_key!r}"
    if raw_key[0] in ('"', "'"):
        q = raw_key[0]
        assert len(raw_key) >= 2 and raw_key[-1] == q, f"malformed quoted YAML key: {raw_key!r}"
        inner = raw_key[1:-1]
        assert "\\" not in inner, f"escape sequence not allowed in YAML key: {raw_key!r}"
        assert q not in inner, f"unescaped quote not allowed in YAML key: {raw_key!r}"
        assert inner, "empty quoted YAML key"
        assert inner != "<<", "YAML merge key '<<' not allowed"
        return inner
    assert re.fullmatch(r"[A-Za-z0-9._/-]+", raw_key), f"disallowed YAML key characters: {raw_key!r}"
    return raw_key


def _split_yaml_mapping_line(text):
    if text == "?" or text.startswith("? "):
        raise AssertionError(f"explicit YAML key syntax not allowed: {text!r}")
    if text[0] in ('"', "'"):
        q = text[0]
        i = 1
        while i < len(text):
            ch = text[i]
            if ch == "\\" and q == '"':
                raise AssertionError(f"escape sequence not allowed in YAML key: {text!r}")
            if ch == q:
                rest = text[i + 1:].lstrip(" \t")
                if rest.startswith(":"):
                    after = rest[1:]
                    if not after or after[0] in (" ", "\t"):
                        return text[:i + 1], after.strip()
                    raise AssertionError(f"unexpected characters after YAML key colon: {text!r}")
                return None
            i += 1
        raise AssertionError(f"unterminated quoted YAML key: {text!r}")
    for i, ch in enumerate(text):
        if ch == ":" and (i + 1 == len(text) or text[i + 1] in (" ", "\t")):
            return text[:i].rstrip(" \t"), text[i + 1:].strip()
    return None


def _parse_yaml_scalar(raw_val):
    assert raw_val, "empty YAML scalar"
    assert raw_val[0] not in ("&", "*", "!", "?", "|", ">", "@", "`", "%", ","), (
        f"disallowed YAML scalar syntax: {raw_val!r}"
    )
    if raw_val[0] in ('"', "'"):
        q = raw_val[0]
        assert len(raw_val) >= 2 and raw_val[-1] == q, f"malformed quoted YAML scalar: {raw_val!r}"
        inner = raw_val[1:-1]
        assert "\\" not in inner, f"escape sequence not allowed in YAML scalar: {raw_val!r}"
        assert q not in inner, f"unescaped quote not allowed in YAML scalar: {raw_val!r}"
        return QuotedStr(inner)
    assert not any(c in raw_val for c in "{}[]"), f"flow YAML syntax not allowed: {raw_val!r}"
    assert ": " not in raw_val and not raw_val.endswith(":"), (
        f"unexpected mapping separator in YAML scalar: {raw_val!r}"
    )
    return raw_val


def parse_strict_yaml_block(text):
    assert not re.search(r"[\r\x0b\x0c\x1c-\x1e\x85\u2028\u2029]", text), (
        "unexpected line-break or control character in YAML document"
    )
    lines = []
    for raw_line in text.split("\n"):
        assert "\r" not in raw_line, f"unexpected CR in YAML line: {raw_line!r}"
        if not raw_line.strip():
            continue
        m_ws = re.match(r"^[ \t]*", raw_line)
        ws = m_ws.group(0)
        assert "\t" not in ws, f"tab in YAML indentation not allowed: {raw_line!r}"
        indent = len(ws)
        content = _strip_inline_comment(raw_line[indent:])
        if not content:
            continue
        assert content not in ("---", "..."), f"unexpected YAML document marker: {content!r}"
        lines.append((indent, content))
    assert lines, "empty YAML document"

    pos = 0

    def parse_value(raw_val, parent_indent):
        if raw_val == "[]":
            return []
        if raw_val:
            return _parse_yaml_scalar(raw_val)
        assert pos < len(lines), f"unexpected EOF after empty YAML key at indent {parent_indent}"
        next_indent, next_text = lines[pos]
        if next_text == "-" or next_text.startswith("- "):
            assert next_indent >= parent_indent, (
                f"YAML sequence at indent {next_indent} dedented below parent {parent_indent}: {next_text!r}"
            )
            return parse_seq(next_indent)
        assert next_indent > parent_indent, (
            f"YAML mapping value at indent {next_indent} not indented under parent {parent_indent}: {next_text!r}"
        )
        return parse_map(next_indent)

    def parse_seq(seq_indent):
        nonlocal pos
        items = []
        while pos < len(lines) and lines[pos][0] == seq_indent:
            text_line = lines[pos][1]
            if not (text_line == "-" or text_line.startswith("- ")):
                break
            pos += 1
            if text_line == "-":
                assert pos < len(lines) and lines[pos][0] > seq_indent, (
                    f"bare YAML sequence dash missing indented body at indent {seq_indent}"
                )
                items.append(parse_block(lines[pos][0]))
            else:
                after_dash = text_line[2:]
                rest = after_dash.lstrip(" ")
                if not rest:
                    assert pos < len(lines) and lines[pos][0] > seq_indent, (
                        f"bare YAML sequence dash missing indented body at indent {seq_indent}"
                    )
                    items.append(parse_block(lines[pos][0]))
                elif rest == "-" or rest.startswith("- "):
                    raise AssertionError(f"nested inline YAML sequence not allowed: {text_line!r}")
                else:
                    content_indent = seq_indent + len(text_line) - len(rest)
                    kv = _split_yaml_mapping_line(rest)
                    if kv is not None:
                        key = _unquote_yaml_key(kv[0])
                        val = parse_value(kv[1], content_indent)
                        entry = {key: val}
                        while pos < len(lines) and lines[pos][0] == content_indent:
                            c_text = lines[pos][1]
                            if c_text == "-" or c_text.startswith("- "):
                                break
                            c_kv = _split_yaml_mapping_line(c_text)
                            assert c_kv is not None, f"unexpected YAML line in sequence mapping: {c_text!r}"
                            c_key = _unquote_yaml_key(c_kv[0])
                            assert c_key not in entry, f"duplicate YAML key {c_key!r}"
                            pos += 1
                            entry[c_key] = parse_value(c_kv[1], content_indent)
                        assert not (pos < len(lines) and lines[pos][0] > content_indent), (
                            f"inconsistent YAML indentation: {lines[pos][1]!r}"
                        )
                        items.append(entry)
                    else:
                        items.append(_parse_yaml_scalar(rest))
                        assert not (pos < len(lines) and lines[pos][0] > seq_indent), (
                            f"unexpected indented line after YAML scalar item: {lines[pos][1]!r}"
                        )
        assert not (pos < len(lines) and lines[pos][0] > seq_indent), (
            f"inconsistent YAML indentation in sequence: {lines[pos][1]!r}"
        )
        return items

    def parse_map(map_indent):
        nonlocal pos
        mapping = {}
        while pos < len(lines) and lines[pos][0] == map_indent:
            text_line = lines[pos][1]
            if text_line == "-" or text_line.startswith("- "):
                break
            kv = _split_yaml_mapping_line(text_line)
            assert kv is not None, f"unexpected YAML mapping line: {text_line!r}"
            key = _unquote_yaml_key(kv[0])
            assert key not in mapping, f"duplicate YAML key {key!r}"
            pos += 1
            mapping[key] = parse_value(kv[1], map_indent)
        assert not (pos < len(lines) and lines[pos][0] > map_indent), (
            f"inconsistent YAML indentation in mapping: {lines[pos][1]!r}"
        )
        return mapping

    def parse_block(indent):
        text_line = lines[pos][1]
        if text_line == "-" or text_line.startswith("- "):
            return parse_seq(indent)
        if _split_yaml_mapping_line(text_line) is not None:
            return parse_map(indent)
        raise AssertionError(f"unexpected YAML block line: {text_line!r}")

    doc_obj = parse_block(lines[0][0])
    assert pos == len(lines), f"unexpected trailing YAML line at indent {lines[pos][0]}: {lines[pos][1]!r}"
    return doc_obj


def check_cloudflared_networkpolicy(doc):
    np = parse_strict_yaml_block(doc)
    assert isinstance(np, dict), "cloudflared NetworkPolicy must parse as a mapping"
    spec = np.get("spec")
    assert isinstance(spec, dict), "cloudflared NetworkPolicy missing spec mapping"
    assert set(spec.keys()) == {"podSelector", "policyTypes", "ingress", "egress"}, (
        f"cloudflared NetworkPolicy spec has unexpected keys: {sorted(spec.keys())}"
    )
    policy_types = spec["policyTypes"]
    assert isinstance(policy_types, list) and all(isinstance(x, str) for x in policy_types), (
        "cloudflared NetworkPolicy policyTypes must be a list of strings"
    )
    assert {"Ingress", "Egress"}.issubset(set(policy_types)), (
        f"cloudflared NetworkPolicy policyTypes must include Ingress and Egress, got {sorted(set(policy_types))}"
    )
    assert spec["ingress"] == [], "cloudflared NetworkPolicy must set ingress: []"
    ps = spec["podSelector"]
    assert isinstance(ps, dict) and set(ps.keys()) == {"matchLabels"}, (
        f"cloudflared NetworkPolicy spec.podSelector must use matchLabels only, got {ps!r}"
    )
    sel_ml = ps["matchLabels"]
    assert isinstance(sel_ml, dict), (
        f"cloudflared NetworkPolicy spec.podSelector.matchLabels must be a mapping, got {sel_ml!r}"
    )
    assert sel_ml.get("app.kubernetes.io/component") == "cloudflared", (
        f"cloudflared NetworkPolicy spec.podSelector must select cloudflared, got {sel_ml!r}"
    )
    sel_name = sel_ml.get("app.kubernetes.io/name")
    sel_instance = sel_ml.get("app.kubernetes.io/instance")
    assert isinstance(sel_name, str) and sel_name, (
        f"cloudflared NetworkPolicy spec.podSelector missing non-empty app.kubernetes.io/name: {sel_ml!r}"
    )
    assert isinstance(sel_instance, str) and sel_instance, (
        f"cloudflared NetworkPolicy spec.podSelector missing non-empty app.kubernetes.io/instance: {sel_ml!r}"
    )
    egress = spec["egress"]
    assert isinstance(egress, list) and egress, "cloudflared NetworkPolicy has empty egress section"

    req_v4_except = {
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
        "100.64.0.0/10",
        "127.0.0.0/8",
    }
    req_v6_except = {"fc00::/7", "fe80::/10", "::1/128"}
    allowed_protos = {53: ("TCP", "UDP"), 443: ("TCP",), 7844: ("TCP",), 8444: ("TCP",)}
    allowed_ports = set(allowed_protos.keys())
    covered_ports = set()

    for rule in egress:
        assert isinstance(rule, dict), f"cloudflared NetworkPolicy egress rule must be a mapping, got {rule!r}"
        assert set(rule.keys()) <= {"to", "ports"} and "ports" in rule, (
            f"cloudflared NetworkPolicy egress rule has invalid keys: {sorted(rule.keys())}"
        )
        ports = rule["ports"]
        assert isinstance(ports, list) and ports, "cloudflared NetworkPolicy egress rule must have non-empty ports"
        port_nums = set()
        for entry in ports:
            assert isinstance(entry, dict), (
                f"cloudflared NetworkPolicy egress rule port entry must be a mapping, got {entry!r}"
            )
            assert set(entry.keys()) == {"protocol", "port"}, (
                f"cloudflared NetworkPolicy egress rule port entry must have exactly protocol and port, got {sorted(entry.keys())}"
            )
            proto = entry["protocol"]
            assert isinstance(proto, str) and proto in ("TCP", "UDP"), (
                f"cloudflared NetworkPolicy egress rule invalid protocol: {proto!r}"
            )
            raw_port = entry["port"]
            assert (
                isinstance(raw_port, str)
                and not isinstance(raw_port, QuotedStr)
                and re.fullmatch(r"[1-9][0-9]*", raw_port)
            ), f"cloudflared NetworkPolicy egress rule port must be strict positive integer literal, got {raw_port!r}"
            port_num = int(raw_port)
            assert 1 <= port_num <= 65535, (
                f"cloudflared NetworkPolicy egress rule port out of range 1..65535: {port_num}"
            )
            assert port_num in allowed_ports, (
                f"cloudflared NetworkPolicy egress rule port {port_num} not in allowed set {sorted(allowed_ports)}"
            )
            assert proto in allowed_protos[port_num], (
                f"cloudflared NetworkPolicy egress rule port {port_num} disallows protocol {proto!r}"
            )
            port_nums.add(port_num)
        covered_ports.update(port_nums)

        if 8444 in port_nums:
            assert port_nums == {8444}, (
                f"cloudflared NetworkPolicy rule mixes port 8444 with {sorted(port_nums - {8444})}"
            )
            peers = rule.get("to")
            assert isinstance(peers, list) and peers, (
                "cloudflared NetworkPolicy port 8444 rule must specify non-empty to:"
            )
            for peer in peers:
                assert isinstance(peer, dict) and set(peer.keys()) == {"podSelector"}, (
                    f"cloudflared NetworkPolicy port 8444 rule must select podSelector only, got {peer!r}"
                )
                ps = peer["podSelector"]
                assert isinstance(ps, dict) and set(ps.keys()) == {"matchLabels"}, (
                    f"cloudflared NetworkPolicy port 8444 podSelector must use matchLabels only, got {ps!r}"
                )
                ml = ps["matchLabels"]
                assert (
                    isinstance(ml, dict)
                    and ml.get("app.kubernetes.io/component") == "caddy"
                    and ml.get("app.kubernetes.io/name") == sel_name
                    and ml.get("app.kubernetes.io/instance") == sel_instance
                ), (
                    f"cloudflared NetworkPolicy port 8444 rule must select caddy in the same app/instance ({sel_name!r}/{sel_instance!r}), got {ml!r}"
                )
        elif port_nums & {443, 7844}:
            assert port_nums <= {443, 7844}, (
                f"cloudflared NetworkPolicy rule mixes edge ports with {sorted(port_nums - {443, 7844})}"
            )
            peers = rule.get("to")
            assert isinstance(peers, list) and peers, (
                f"cloudflared NetworkPolicy egress on ports {sorted(port_nums)} must specify non-empty to:"
            )
            for peer in peers:
                assert isinstance(peer, dict) and set(peer.keys()) == {"ipBlock"}, (
                    f"cloudflared NetworkPolicy egress on ports {sorted(port_nums)} must use ipBlock peers exclusively, got {peer!r}"
                )
                block = peer["ipBlock"]
                assert isinstance(block, dict) and set(block.keys()) == {"cidr", "except"}, (
                    f"cloudflared NetworkPolicy ipBlock must specify exactly cidr and except, got {block!r}"
                )
                cidr = block["cidr"]
                assert isinstance(cidr, str) and cidr in ("0.0.0.0/0", "::/0"), (
                    f"cloudflared NetworkPolicy ipBlock unexpected cidr {cidr!r}"
                )
                excepts = block["except"]
                assert isinstance(excepts, list) and excepts and all(isinstance(c, str) for c in excepts), (
                    f"cloudflared NetworkPolicy ipBlock {cidr} except must be a non-empty list of strings"
                )
                req_except = req_v6_except if cidr == "::/0" else req_v4_except
                missing = req_except - set(excepts)
                assert not missing, (
                    f"cloudflared NetworkPolicy ports {sorted(port_nums)} ipBlock {cidr} missing except CIDRs: {sorted(missing)}"
                )
        else:
            assert port_nums == {53}, (
                f"cloudflared NetworkPolicy unexpected egress ports: {sorted(port_nums)}"
            )
            assert "to" not in rule, (
                "cloudflared NetworkPolicy DNS rule must not specify to:"
            )

    missing_ports = allowed_ports - covered_ports
    assert not missing_ports, (
        f"cloudflared NetworkPolicy missing egress rules for ports: {sorted(missing_ports)}"
    )


def check_security_invariants(raw, require_cloudflared=False):
    assert "defaultMode: 0400" not in raw, "Secret volume used 0400 (unreadable by non-root pods)"
    workload_components = set()
    netpol_components = set()
    cloudflared_np_count = 0
    docs = raw.split("\n---\n")
    if docs and docs[0].startswith("---\n"):
        docs[0] = docs[0][4:]
    for doc in docs:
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
            np = parse_strict_yaml_block(doc)
            assert isinstance(np, dict), "NetworkPolicy must parse as a mapping"
            spec = np.get("spec")
            assert isinstance(spec, dict), "NetworkPolicy missing spec mapping"
            ps = spec.get("podSelector")
            assert isinstance(ps, dict) and set(ps.keys()) == {"matchLabels"}, (
                f"NetworkPolicy spec.podSelector must use matchLabels only, got {ps!r}"
            )
            ml = ps["matchLabels"]
            assert isinstance(ml, dict), (
                f"NetworkPolicy spec.podSelector.matchLabels must be a mapping, got {ml!r}"
            )
            comp = ml.get("app.kubernetes.io/component")
            assert isinstance(comp, str) and comp, (
                f"NetworkPolicy spec.podSelector.matchLabels missing non-empty app.kubernetes.io/component: {ml!r}"
            )
            netpol_components.add(comp)
            if comp == "cloudflared":
                cloudflared_np_count += 1
                check_cloudflared_networkpolicy(doc)
    if require_cloudflared:
        assert "cloudflared" in workload_components, "cloudflared Deployment missing from edge-case render"
        assert cloudflared_np_count == 1, (
            f"expected exactly 1 cloudflared NetworkPolicy, got {cloudflared_np_count}"
        )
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

# app Deployment renders NODE_BASE (default and overridden via image.nodeBase).
app_docs = [
    d for d in raw.split("\n---\n")
    if re.search(r"^kind:\s*Deployment", d, re.M)
    and re.search(r"  name: guardian-app$", d, re.M)
]
assert len(app_docs) == 1, f"expected 1 workload for app, got {len(app_docs)}"
assert re.search(r'name: NODE_BASE\n\s+value: "node:26-trixie-slim"', app_docs[0]), (
    "app Deployment missing default NODE_BASE=node:26-trixie-slim"
)
assert app_docs[0].count("path: /login") == 2, (
    "app Deployment readinessProbe and livenessProbe must target /login directly"
)
app_fips = open("/out/app-fips.yaml", encoding="utf-8").read()
assert re.search(r'name: NODE_BASE\n\s+value: "guardian/node-fips:24\.24\.0"', app_fips), (
    "app Deployment did not render overridden NODE_BASE=guardian/node-fips:24.24.0"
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
    (
        "bare-dash to peer on 8444",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        -\n"
        "          podSelector: {}\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 8444\n",
    ),
    (
        "indent-6 to peer on 8444",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "      - podSelector: {}\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 8444\n",
    ),
    (
        "bare-dash to peer on 7844/443",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        -\n"
        "          ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n",
    ),
    (
        "indent-6 to peer on 7844/443",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "      - ipBlock:\n"
        "          cidr: 0.0.0.0/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 443\n",
    ),
    (
        "quoted \"port\": 443 rule with unexcepted 0.0.0.0/0",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          \"port\": 443\n",
    ),
    (
        "single-quoted 'port': 8444 rule with 0.0.0.0/0",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          'port': 8444\n",
    ),
    (
        "leading-zero port: 0673 rule with 0.0.0.0/0",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 0673\n",
    ),
    (
        "duplicate except: [] inside 0.0.0.0/0 ipBlock",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "            except:\n"
        "              - 10.0.0.0/8\n"
        "              - 172.16.0.0/12\n"
        "              - 192.168.0.0/16\n"
        "              - 169.254.0.0/16\n"
        "              - 100.64.0.0/10\n"
        "              - 127.0.0.0/8\n"
        "            except: []\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 443\n",
    ),
    (
        "duplicate cidr: ::/0 inside 0.0.0.0/0 ipBlock",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "            except:\n"
        "              - 10.0.0.0/8\n"
        "              - 172.16.0.0/12\n"
        "              - 192.168.0.0/16\n"
        "              - 169.254.0.0/16\n"
        "              - 100.64.0.0/10\n"
        "              - 127.0.0.0/8\n"
        "            cidr: ::/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 443\n",
    ),
    (
        "unexpected port 80 egress rule to 0.0.0.0/0",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    - to:\n"
        "        - ipBlock:\n"
        "            cidr: 0.0.0.0/0\n"
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 80\n",
    ),
    (
        "\\x85 comment-injected extra egress rule",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443\n"
        "    # benign\x85    - to:\x85        - ipBlock:\x85            cidr: 0.0.0.0/0\x85      ports:\x85        - protocol: TCP\x85          port: 22\n",
    ),
    (
        "\\u2028 comment-injected endPort: 65535",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 443 # ok\u2028          endPort: 65535\n",
    ),
    (
        "Unicode digit port 4\\u0664\\u0663",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: TCP\n"
        "          port: 4\u0664\u0663\n",
    ),
    (
        "UDP on port 443",
        "      ports:\n"
        "        - protocol: TCP\n"
        "          port: 7844\n"
        "        - protocol: UDP\n"
        "          port: 443\n",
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

cf_sel_block = (
    "  podSelector:\n"
    "    matchLabels:\n"
    "      app.kubernetes.io/name: guardian\n"
    "      app.kubernetes.io/instance: a-long-guardian-release-name-exceeding-44-chars-123\n"
    "      app.kubernetes.io/component: cloudflared\n"
)
assert edge_raw.count(cf_sel_block) == 1, "expected unique cloudflared podSelector block in edge.yaml"

cf_caddy_peer_block = (
    "    - to:\n"
    "        - podSelector:\n"
    "            matchLabels:\n"
    "              app.kubernetes.io/name: guardian\n"
    "              app.kubernetes.io/instance: a-long-guardian-release-name-exceeding-44-chars-123\n"
    "              app.kubernetes.io/component: caddy\n"
    "      ports:\n"
    "        - protocol: TCP\n"
    "          port: 8444\n"
)
assert edge_raw.count(cf_caddy_peer_block) == 1, "expected unique cloudflared caddy 8444 peer block in edge.yaml"

bad_np_cases = [
    (
        "spec.podSelector.matchExpressions on cloudflared NetworkPolicy",
        edge_raw.replace(
            cf_sel_block,
            cf_sel_block
            + "    matchExpressions:\n"
            + "      - key: app.kubernetes.io/component\n"
            + "        operator: Exists\n",
            1,
        ),
    ),
    (
        "unscoped caddy peer selector on port 8444",
        edge_raw.replace(
            cf_caddy_peer_block,
            "    - to:\n"
            "        - podSelector:\n"
            "            matchLabels:\n"
            "              app.kubernetes.io/component: caddy\n"
            "      ports:\n"
            "        - protocol: TCP\n"
            "          port: 8444\n",
            1,
        ),
    ),
    (
        "appended additive NetworkPolicy with podSelector: {} granting unrestricted egress",
        edge_raw
        + "\n---\n"
        + "apiVersion: networking.k8s.io/v1\n"
        + "kind: NetworkPolicy\n"
        + "metadata:\n"
        + "  name: guardian-additive\n"
        + "spec:\n"
        + "  podSelector: {}\n"
        + "  policyTypes:\n"
        + "    - Egress\n"
        + "  egress:\n"
        + "    - to:\n"
        + "        - ipBlock:\n"
        + "            cidr: 0.0.0.0/0\n",
    ),
]
for label, mutated in bad_np_cases:
    assert mutated != edge_raw
    try:
        check_security_invariants(mutated, require_cloudflared=True)
    except AssertionError:
        pass
    else:
        unrejected.append(label)

assert not unrejected, f"ports parser failed to reject: {unrejected}"
print("helm-check: cloudflared NetworkPolicy ports parser negative self-tests ok")

# 7. Verify guardian.profileDefaults in _helpers.tpl matches profiles/*.env exactly.
helpers_text = open("/repo/charts/guardian/templates/_helpers.tpl", encoding="utf-8").read()
m_prof = re.search(
    r'\{\{- define "guardian\.profileDefaults" -\}\}(.*?)\{\{- end \}\}',
    helpers_text,
    re.S,
)
assert m_prof, "guardian.profileDefaults not found in _helpers.tpl"
prof_body = m_prof.group(1)
parts = re.split(r'\{\{- (?:if eq \.Values\.profile "([^"]+)"|else if eq \.Values\.profile "([^"]+)"|else) -\}\}', prof_body)
# parts: [preamble, 'us-dod', None, block1, None, 'au-ism', block2, None, None, block3]
profile_blocks = {}
idx = 1
while idx < len(parts):
    name = parts[idx] or parts[idx + 1] or "uk-mod"
    block = parts[idx + 2]
    kv = {}
    for line in block.splitlines():
        line = line.strip()
        if not line or line.startswith("{{-"):
            continue
        k, v = line.split(": ", 1)
        assert v.startswith('"') and v.endswith('"'), f"expected quoted value in profileDefaults: {line!r}"
        kv[k] = json.loads(v)
    profile_blocks[name] = kv
    idx += 3

assert set(profile_blocks.keys()) == {"us-dod", "au-ism", "uk-mod"}, f"unexpected profiles: {profile_blocks.keys()}"
env_to_tpl = {
    "KC_SSO_IDLE_TIMEOUT": "ssoIdleTimeout",
    "KC_SSO_MAX_LIFESPAN": "ssoMaxLifespan",
    "KC_PASSWORD_MIN_LENGTH": "passwordMinLength",
    "KC_PASSWORD_HISTORY": "passwordHistory",
    "KC_PASSWORD_MAX_AGE_DAYS": "passwordMaxAgeDays",
    "KC_LOGIN_FAILURE_FACTOR": "loginFailureFactor",
    "KC_EVENTS_EXPIRATION": "eventsExpiration",
    "GUARDIAN_LOGIN_BANNER_ENABLED": "bannerEnabled",
    "GUARDIAN_LOGIN_BANNER_TITLE": "bannerTitle",
    "GUARDIAN_LOGIN_BANNER_TEXT": "bannerText",
}
for prof_name in ("us-dod", "au-ism", "uk-mod"):
    env_map = {}
    for raw_line in open(f"/repo/profiles/{prof_name}.env", encoding="utf-8").read().splitlines():
        s = raw_line.strip()
        if not s or s.startswith("#"):
            continue
        k, v = s.split("=", 1)
        if v.startswith('"') and v.endswith('"'):
            v = v[1:-1]
        env_map[k] = v
    for env_k, tpl_k in env_to_tpl.items():
        assert env_k in env_map, f"profiles/{prof_name}.env missing {env_k}"
        got = profile_blocks[prof_name].get(tpl_k)
        assert got == env_map[env_k], (
            f"profile {prof_name} mismatch for {env_k}/{tpl_k}: _helpers.tpl={got!r} != env={env_map[env_k]!r}"
        )
print("helm-check: guardian.profileDefaults parity with profiles/*.env ok")

# 8. Extract and verify prepare-tls-and-realm secret substitution from brokered.yaml.
import os, subprocess, tempfile
brokered_raw = open("/out/brokered.yaml", encoding="utf-8").read()
m_init = re.search(
    r"              json_escape\(\) \{\n(.*?)              chmod 0400 \"\$out_file\"",
    brokered_raw,
    re.S,
)
assert m_init, "prepare-tls-and-realm substitution block not found in brokered.yaml"
sub_script = "\n".join(line[14:] for line in m_init.group(0).splitlines())
with tempfile.TemporaryDirectory() as td:
    os.makedirs(f"{td}/secrets")
    os.makedirs(f"{td}/realm-template")
    os.makedirs(f"{td}/import-available")
    open(f"{td}/secrets/keycloak_app_client_secret", "w").write('app-"${KC_ACCOUNTS_CLIENT_SECRET}"')
    open(f"{td}/secrets/keycloak_accounts_client_secret", "w").write("acct-secret")
    open(f"{td}/secrets/keycloak_audit_client_secret", "w").write("audit-secret")
    open(f"{td}/secrets/keycloak_service_accounts_client_secret", "w").write("sa-secret")
    open(f"{td}/secrets/agency_idp_client_secret", "w").write("idp-secret")
    open(f"{td}/realm-template/brokered.json", "w").write(json.dumps({
        "displayName": "${AGENCY_IDP_CLIENT_SECRET}",
        "clientSecret": "${AGENCY_IDP_CLIENT_SECRET}",
        "clients": [
            {"id": "app", "secret": "${KC_APP_CLIENT_SECRET}"},
            {"id": "accounts", "secret": "${KC_ACCOUNTS_CLIENT_SECRET}"},
            {"id": "audit", "secret": "${KC_AUDIT_CLIENT_SECRET}"},
            {"id": "sa", "secret": "${KC_SERVICE_ACCOUNTS_CLIENT_SECRET}"},
        ],
    }, indent=2) + "\n")
    patched = (
        sub_script
        .replace("/run/secrets", f"{td}/secrets")
        .replace("/realm-template", f"{td}/realm-template")
        .replace("/opt/keycloak/data/import-available", f"{td}/import-available")
    )
    res = subprocess.run(["bash", "-euo", "pipefail", "-c", patched], capture_output=True, text=True)
    assert res.returncode == 0, f"prepare-tls-and-realm substitution failed: {res.stderr}"
    rendered_realm = json.load(open(f"{td}/import-available/brokered.json", encoding="utf-8"))
    assert rendered_realm["displayName"] == "${AGENCY_IDP_CLIENT_SECRET}", "non-secret field expanded secret placeholder!"
    assert rendered_realm["clientSecret"] == "idp-secret"
    assert rendered_realm["clients"][0]["secret"] == 'app-"${KC_ACCOUNTS_CLIENT_SECRET}"', "cross-secret expansion occurred!"
    assert rendered_realm["clients"][1]["secret"] == "acct-secret"
    assert rendered_realm["clients"][2]["secret"] == "audit-secret"
    assert rendered_realm["clients"][3]["secret"] == "sa-secret"
print("helm-check: prepare-tls-and-realm single-pass secret substitution ok")
PY
