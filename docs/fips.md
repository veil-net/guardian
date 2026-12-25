# FIPS 140-3

This document describes how Guardian achieves FIPS 140-3 validated
application-layer cryptography using freely licensed components, and clearly
defines the boundaries of that claim.

## Opt-in FIPS Node base

By default, `NODE_BASE` uses stock Node (`node:26-trixie-slim`) because
compiling OpenSSL and Node from source for the FIPS base takes 30–60 minutes
and requires outbound access to upstream source tarballs.

To opt into the FIPS Node base, build and push it once as a separate release
step, then set `NODE_BASE` in `secrets/.env`:

```bash
./build-node-fips.sh --tag registry.example/node-fips:24.24.0 --push
# NODE_BASE=registry.example/node-fips:24.24.0
```

`setup.sh` verifies that the referenced image is present locally or pullable
before proceeding and never compiles it during deployment.

`NODE_BASE` controls only whether the Node services (`api`, `app`, `mcp`) run
their TLS, JWT verification, sealing, and evidence-signing operations inside a
validated OpenSSL FIPS provider. **Keycloak runs in strict FIPS mode regardless
of `NODE_BASE`**, using its bundled BC-FIPS provider for password hashing,
TLS, and token signing.

## Scope of the FIPS claim

**Guardian's application-layer cryptography runs through CMVP-validated
modules.** Host kernel FIPS mode is the deployer's responsibility (see
[deployment.md](deployment.md)).

FIPS validation applies to cryptographic modules rather than an entire operating
system (NIST SP 800-53 SC-13). Guardian uses two freely licensed validated
modules:

| Module | Certificate | Covers | Licence |
|---|---|---|---|
| OpenSSL FIPS Provider 3.1.2 | **#4985** (FIPS 140-3), valid to **2030-03-10** | Node services on the opt-in FIPS base (PostgreSQL is not covered: [compliance.md](compliance.md), gap 15) | Apache 2.0 |
| Bouncy Castle BC-FJA | FIPS 140-3 certified | Keycloak (JVM) | MIT |

BC-FIPS jars are MIT-licensed for both open-source and commercial deployments;
Keyfactor sells commercial support rather than the library itself.

## FIPS 140-2 ended on 21 September 2026

All FIPS 140-2 certificates moved to historical status on **21 September 2026**.
Older OpenSSL FIPS providers (3.0.8 and 3.0.9, certificates #4282 and #4811)
were FIPS 140-2 and are no longer valid.

Guardian pins **OpenSSL FIPS Provider 3.1.2 (certificate #4985)**, validated
under FIPS 140-3 through March 2030. `node-fips/Dockerfile` documents this pin
explicitly to prevent accidental downgrades to a 3.0.x provider.

## Why two OpenSSL versions are built

`node-fips/Dockerfile` intentionally compiles two OpenSSL versions:

- **OpenSSL 3.5.10** provides `libcrypto` and `libssl` — the current patched
  libraries linked by Node.
- **OpenSSL 3.1.2** provides only `fips.so` — the NIST-certified FIPS provider
  module.

The certified 3.1.2 provider is binary-compatible with newer OpenSSL 3.x
`libcrypto` libraries, allowing Node to stay on patched OpenSSL releases
without compiling Node directly against an older OpenSSL branch.

During the image build, `openssl fipsinstall` generates `fipsmodule.cnf` with
the integrity MAC for the exact `fips.so` binary shipped in the image. Copying
or rebuilding `fips.so` without re-running `fipsinstall` causes the provider to
refuse to load.

## Why Node.js requires a custom FIPS build

Official Node.js binaries do not bundle the OpenSSL FIPS provider; a stock
`node:26-trixie-slim` image cannot run validated FIPS crypto regardless of
configuration. Node must be compiled with `--shared-openssl --openssl-is-fips`
against an `enable-fips` OpenSSL build.

| Approach | Licence | Verdict |
|---|---|---|
| Chainguard `node-fips` | Paid enterprise tier | Conflicts with no-commercial-tier requirement |
| Minimus | Free catalog (opened June 2026) | Adds an external vendor to the supply chain |
| **Self-built (`node-fips/Dockerfile`)** | Apache 2.0 | **Chosen** — minimal Dockerfile with pinned checksums |

The FIPS base tracks Node 24 LTS (while the stock base uses Node 26) so
major-version transitions are validated against shared-OpenSSL builds before
adoption. `build-node-fips.sh` warns when a newer patch or LTS release is
available, and `api`, `app`, and `mcp` type-check against `@types/node` 24.

Before pushing, `build-node-fips.sh` probes `crypto.getFips() === 1` directly
(without calling `crypto.setFips(true)`) alongside
`process.config.variables.node_shared_openssl === true`. Calling `setFips(true)`
would be insufficient because Node allows toggling the flag on stock builds
without a validated provider loaded. The script aborts rather than pushing any
image that fails this check.

## Keeping the Node cryptographic surface small

Node performs four cryptographic operations:
1. TLS connections
2. JWT signature verification
3. AES-256-GCM sealing of database secrets
4. Evidence-pack manifest signing (`api/src/audit/evidence/signing.service.ts`)
   using ECDSA P-384 (plus ML-DSA-87 when running on stock Node, where OpenSSL's
   default provider supports ML-DSA; on the FIPS base, packs carry the validated
   ECDSA P-384 signature only — see
   [gap 20](compliance.md#20-evidence-packs-are-signed-by-keys-guardian-itself-holds))

Keycloak handles all password hashing, KDFs, and user credentials inside
BC-FIPS, keeping Node's cryptographic scope minimal and straightforward to audit.

## What is not in the Node layer at all

`anchord` is a Go binary supervised by the API to sign overlay realm and node
credentials using ML-DSA. Because Go uses its own cryptographic implementation
rather than OpenSSL, `anchord` does not run inside Node's `fips.so` provider.

| Operation | Implementation | FIPS status |
|---|---|---|
| Realm and anchor credential signing | ML-DSA (FIPS 204) in Go (`crypto/mldsa` in `anchord`) | Approved algorithm; unvalidated Go implementation (not inside a CMVP module) |

### Scope of the exception

Because ML-DSA signatures enforce node admission on every overlay handshake
with no separate validated control underneath them, this exception cannot be
narrowed to a transport-only detail and is documented in full.

### Rationale for acceptance

Anchor's overlay protocol mandates ML-DSA identities with no alternative cipher
mode. Replacing Go's reviewed standard-library `crypto/mldsa` with a custom
OpenSSL wrapper would introduce greater implementation risk than using the
upstream Go library.

### Mitigations

- Signing keys are **sealed at rest with AES-256-GCM** via the validated Node
  provider; `anchord` receives a seed inline over its Unix socket only for the
  duration of a signing call and never writes it to disk.
- The signing daemon runs with `-allow-observability=false` and is never started
  as an overlay participant — it binds no network ports and exposes only a
  `0600` Unix socket gated by a per-spawn bearer token. Per-realm admin nodes
  run as separate `anchord` processes with `-allow-credentials=false` and hold
  only their own ephemeral identity.
- The `anchord` and `anchorctl` binaries are root-owned and read-only to the
  supervising `node` user, and the API image build rejects any `anchorctl`
  binary exposing the `root` subcommand.

### Accreditation framing

Describe the deployment accurately: the Node layer uses a validated FIPS 140-3
provider for TLS, signature verification, sealing, and ECDSA evidence signing;
Keycloak runs strict BC-FIPS; overlay credential signing uses FIPS 204 ML-DSA
in Go's unvalidated standard-library implementation.

> Confirm acceptance of this Go ML-DSA exception with your accreditor before
> deploying, as no configuration flag changes it.

## Password hashing

Keycloak enforces PBKDF2-HMAC-SHA512 at 210,000 iterations in the realm
password policy:

```
hashAlgorithm(pbkdf2-sha512) and hashIterations(210000)
```

Although Argon2 is stronger against GPU cracking, Argon2, bcrypt, and scrypt
are not FIPS-approved algorithms. PBKDF2 is required to satisfy FIPS 140-3 /
SC-13. The 210,000 iteration count follows OWASP guidance for SHA-512 (exceeding
NIST SP 800-132 minimums).

## Containers do not inherit host crypto

Containers inherit the host kernel's FIPS mode flag but carry their own
userspace OpenSSL libraries. On a FIPS-mode host, containers lacking a userspace
FIPS provider fail cryptographic operations at runtime rather than falling back
silently.

Of Guardian's images, Keycloak (BC-FIPS) and the opt-in FIPS-base builds of
`api`, `mcp`, and `app` include validated providers (see
[compliance.md](compliance.md), gap 15). Any additional container deployed on a
FIPS-mode host must carry its own provider or explicitly set
`OPENSSL_FORCE_FIPS_MODE=0` with documented justification. Always test on a
FIPS-mode host before accreditation.

## Verifying FIPS mode

The `node-fips` Dockerfile verifies the provider during the build so an image
cannot silently run unvalidated crypto:

```dockerfile
RUN openssl list -providers | grep -q "OpenSSL FIPS Provider" \
 && node -e "if(!require('crypto').getFips()) process.exit(1)"
```

Similarly, `keycloak/entrypoint.sh` refuses to start in strict FIPS mode if no
`bc-fips-*.jar` exists in `providers/`.

At runtime:

```bash
docker compose exec api node -e "console.log(require('crypto').getFips())"   # 1 on FIPS base, 0 on stock Node
docker compose logs keycloak | grep -i "fips"                               # strict FIPS active
```

## Host kernel FIPS note

Application-layer cryptography is covered by the freely licensed modules above.
If an accreditor also requires a CMVP-validated host **kernel**, that is an OS
procurement decision (for example, Ubuntu Pro or RHEL subscriptions; note that
NIST's Modules-in-Process list for distributions such as Rocky Linux is not
equivalent to active validation). Clarify host-kernel validation requirements
with your accreditor early in procurement.
