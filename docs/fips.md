# FIPS

How this stack achieves FIPS 140-3 validated cryptography using only freely
licensed components, and where the boundary of that claim sits.

## Opt-in, and what that means

**The FIPS base is not the default.** `NODE_BASE` is stock Node unless a
deployment names the FIPS image, because producing that image compiles OpenSSL
and Node from source and takes 30-60 minutes — a cost no deployment should pay
by accident, and one that would stop the stack building at all on a host without
a route to the sources.

```bash
./build-node-fips.sh --tag registry.example/node-fips:24.23.0 --push   # release job, your registry
# NODE_BASE=registry.example/node-fips:24.23.0                          # in secrets/.env
```

`setup.sh` checks the image is present or pullable and stops if it is not. It
never builds one, so a deployment run can be timed.

What changes with the base is **only** whether the Node layer's cryptography
runs inside a validated module. Everything else is identical, and in particular
**Keycloak runs in strict FIPS either way** — it carries its own BC-FIPS
provider, which is where password hashing and token signing happen. So a
deployment on the stock base still has the identity layer inside a validated
module; what it lacks is the same claim for the API and BFF's TLS and JWT
verification.

Deployments that must assert FIPS for the whole stack opt in. Deployments that
must not fail to build on an air-gapped host do not. Both are supported, and the
difference is one line in `secrets/.env`.

## The claim, precisely

**Guardian's application-layer cryptography runs through CMVP-validated
modules.** The host's kernel-level FIPS posture is the deployer's
responsibility and is not claimed here — see [deployment.md](deployment.md).

That split matters because FIPS validation attaches to a **module**, not to an
operating system. NIST SP 800-53 SC-13 asks that cryptographic operations run
through a validated module. Two free, validated modules cover this stack:

| Module | Certificate | Covers | Licence |
|---|---|---|---|
| OpenSSL FIPS Provider 3.1.2 | **#4985** (140-3), valid to **2030-03-10** | Node, on the opt-in FIPS base (Postgres is not covered: [compliance.md](compliance.md), gap 15) | Apache 2.0 |
| Bouncy Castle BC-FJA | FIPS 140-3 certified | Keycloak (JVM) | **MIT** |

BC-FIPS being MIT was the single biggest risk to the no-commercial-limitations
constraint. A FIPS-certified crypto provider that turned out to be commercially
licensed would have sunk the whole approach. It is not: the FIPS jars are MIT,
free for open-source and commercial use. Keyfactor sells support, not the
library.

## FIPS 140-2 ended on 21 September 2026

**Every FIPS 140-2 certificate went historical on 21 September 2026.**

The older OpenSSL FIPS providers — 3.0.8 and 3.0.9, certificates **#4282** and
**#4811** — are 140-2, and anything still built against them has run no
validated module since that date.

This stack pins **OpenSSL FIPS Provider 3.1.2, certificate #4985**, which is
140-3 and valid to March 2030. `node-fips/Dockerfile` states this in a comment
at the top so nobody "helpfully" bumps it to a 3.0.x provider.

## Why two OpenSSL versions in one image

`node-fips/Dockerfile` builds two OpenSSL trees, which looks redundant and is
not:

- **3.5.10** provides `libcrypto`/`libssl` — the current, patched library Node
  links against.
- **3.1.2** provides `fips.so` — the module NIST actually certified. Nothing
  else from that build is kept.

The validated 3.1.2 provider is supported against any 3.x libcrypto. Using it
this way keeps the certified module without pinning Node to a two-year-old
OpenSSL and its accumulated CVEs. The alternative — building Node directly
against 3.1.2 — trades current patches for a simpler Dockerfile, which is the
wrong trade.

After assembly, `openssl fipsinstall` computes the module's integrity MAC into
`fipsmodule.cnf`. This must run against the exact `fips.so` that ships in the
image; a copied or rebuilt module invalidates the MAC and the provider refuses
to load.

## Node.js does not ship FIPS

Official Node.js builds **do not include the OpenSSL FIPS module**. A stock
`node:26-trixie-slim` cannot do FIPS crypto no matter how it is configured.
Node must be built with `--shared-openssl --openssl-is-fips` against an OpenSSL
built with `enable-fips`.

Three options were considered:

| Approach | Licence | Verdict |
|---|---|---|
| Chainguard `node-fips` | **Paid** — FIPS is an enterprise tier | Fails the constraint |
| Minimus | Catalog opened free June 2026 | Viable, but a vendor in the supply chain |
| **Build our own** | Apache 2.0 | **Chosen** |

`node-fips/Dockerfile` is four short stages, has no vendor in the
supply chain, and we control the pin. It takes 30–60 minutes to build because it
compiles OpenSSL and Node from source — which is why `build-node-fips.sh` is a
release job rather than a deployment step. Build it once, push it to your
registry, and reference it by digest.

It is on Node 24 while the stock base is on 26. The FIPS base follows an LTS
line and takes every release on it, since that is where Node's security fixes
land, but it moves to a new line deliberately: a new major means checking the
shared-OpenSSL build and the provider against it first. `build-node-fips.sh`
warns when the pin is behind its line's newest release, and says when a newer
LTS line exists. The API and the console are type-checked against Node 24's
types (`@types/node` 24), so nothing in them needs the newer runtime.

That script verifies before it pushes. `crypto.getFips()` is 1 on this image —
its own build refuses to finish otherwise — but `crypto.setFips(true)` succeeds on
a stock image too, since Node flips OpenSSL's flag whether or not a validated
provider is behind it, so the check that means something is
`process.config.variables.node_shared_openssl`: false in every official build and
true only when Node was configured against a shared OpenSSL, which is what makes
loading `fips.so` possible at all. (The provider reaches Node through the
`nodejs_conf` section of `openssl.cnf`; Node reads no other unless started with
`--openssl-shared-config`.) An image failing that check is refused
rather than pushed: an ordinary Node image wearing the `node-fips` name is worse
than not having one.

## Keeping the Node surface small

The Node layer's cryptographic surface is **four operations**: TLS, JWT
signature verification, AES-256-GCM sealing of the handful of secrets this
deployment holds at rest, and signing evidence packs' manifests
(`api/src/audit/evidence/signing.service.ts`) with keys the API makes at first
boot and seals — ECDSA P-384 always, ML-DSA-87 where the runtime has it —
beside the SHA-256 and random bytes they and the conflux checks use. On the
FIPS base all of it runs inside the validated provider, which has no ML-DSA, so
packs there carry the ECDSA signature alone. On the stock base ML-DSA-87 runs in
OpenSSL's default provider, outside any validated module
([gap 20](compliance.md#20-evidence-packs-are-signed-by-keys-guardian-itself-holds)).

That is deliberate. Keycloak owns every credential, so the API never hashes a
password, never runs a KDF, never stores a user key. Password hashing — the
operation where FIPS actually bites, because argon2 and bcrypt are *not*
approved and PBKDF2 is the only sanctioned option — happens entirely inside
Keycloak, where BC-FIPS handles it.

A small surface is what makes this auditable. "Our Node services do TLS, verify
signatures, seal with AES-GCM and sign evidence with ECDSA, all through a
validated provider, and sign it with ML-DSA only where none is" is a sentence an
assessor can check.

## What is not in the Node layer at all

**The largest exception in this deployment is a process, not a library.**

`anchord` is a Go binary the API supervises. It signs realm and anchor
credentials with ML-DSA, and it does not use the OpenSSL this image links Node
against — a Go binary has its own crypto, and `node-fips` is Node's.

| | Operation | Position |
|---|---|---|
| Realm and anchor credentials | **ML-DSA signing**, in Go, in `anchord` | Approved as an algorithm under FIPS 204. The implementation is the Go standard library's `crypto/mldsa`, claimed here as **no** validated module, and it does not run inside one |

### Why this one cannot be contained

A signing exception is usually argued down by pointing at what sits underneath
it: a signature that authenticates a *session* protects nothing at rest, and the
transport carrying it is still TLS through the validated provider. That argument
is not available here.

**These signatures *are* the control.** They are what admits a node to a
realm, anchor checks them at every handshake, and nothing sits underneath them
doing the same job validated. The exception is therefore stated at its full size
rather than bounded.

### Why it is accepted rather than open

The algorithm is not negotiable: anchor's protocol fixes ML-DSA, an anchor
identity *is* an ML-DSA key pair, and there is no mode that steers the signature
toward a different module — the choice is to run this overlay or not to.

Re-implementing it to route through OpenSSL would trade a reviewed upstream
implementation for one this project maintains alone, against the mechanism the
whole overlay's authentication rests on. That is the worse position, not the
better one — the same argument the entry it replaces made, and the same
conclusion.

### What limits the exposure

- The key material it signs with is **sealed at rest with AES-256-GCM through
  the validated provider**. The unvalidated code sees a seed for the length of
  one signature, inline over a socket, and writes it nowhere.
- The signing daemon hosts **no anchor**: spawned with
  `-allow-observability=false`, never `Start`ed, so it binds no network port,
  joins no realm and has no peers. Its whole surface is a `0600` Unix socket
  behind a token regenerated on every spawn. The admin nodes are other `anchord`
  processes, spawned with `-allow-credentials=false` too: they host an anchor and
  hold no key but their own identity.
- Its binaries are **root-owned and not writable by the uid that supervises
  them**, and the image build refuses an `anchorctl` that has a `root` command —
  the unrestricted `anchoradmin` renamed would ship a realm-root minting tool
  into every deployment.

### Say it precisely

Do not describe this deployment as wholly validated. Describe it as: the Node
layer is validated for TLS, signature verification and sealing; credential
signing is FIPS 204 ML-DSA in an unvalidated Go implementation, by design and
without an alternative.

> **Ask an accreditor about this before deploying, not after.** It is the one
> item in the stack where the answer might genuinely be no, and no configuration
> change moves it.

## Password hashing

PBKDF2-HMAC-SHA512 at 210,000 iterations, set in the realm password policy:

```
hashAlgorithm(pbkdf2-sha512) and hashIterations(210000)
```

Argon2 is the cryptographically better algorithm and is **not usable here** —
it is not FIPS-approved, and the IETF/NIST process has not concluded. Bcrypt and
scrypt are likewise unapproved. PBKDF2 is the only sanctioned option under
FIPS 140-3, mapping to SC-13. The iteration count, 210,000, is OWASP's figure
for SHA-512 (SHA-256 would want 600,000); NIST SP 800-132 sets only a floor far
below it.

This is a case where the compliance constraint overrides the security-engineering
preference, and it is not negotiable by argument.

## Containers do not inherit host crypto

**This is the trap that breaks deployments.**

A container inherits the host kernel's FIPS mode, but carries its **own**
userspace OpenSSL. When a container lands on a FIPS-mode host without FIPS
modules inside the image, OpenSSL attempts to load a provider that is not there
and cryptographic operations **fail outright**. This is documented breakage, not
silent non-compliance.

So "the host isn't our concern" is true for the kernel and false for the images.
Of the images this stack ships, only Keycloak (BC-FIPS) and, on the opt-in base,
the api, mcp, and app carry a validated provider ([compliance.md](compliance.md), gap 15);
any image added to it must carry its own or be explicitly opted out with
`OPENSSL_FORCE_FIPS_MODE=0` and a documented justification.

**Test on a FIPS-mode host before declaring the stack deployable.** An untested
stack will not start there.

## Verifying

The `node-fips` image fails its own build if the provider is not active:

```dockerfile
RUN openssl list -providers | grep -q "OpenSSL FIPS Provider" \
 && node -e "if(!require('crypto').getFips()) process.exit(1)"
```

Without that check the image can look correct while silently running
non-validated crypto — the worst outcome, because it passes review.

For Keycloak, `keycloak/entrypoint.sh` refuses to start if strict FIPS is
requested and no `bc-fips-*.jar` is present in `providers/`. A silent fallback
to the default BouncyCastle provider would produce a system that appears
compliant and is not.

At runtime:

```bash
docker compose exec api node -e "console.log(require('crypto').getFips())"   # 1 on the FIPS base, 0 on stock Node
docker compose logs keycloak | grep -i "fips"                                 # strict mode
```

## Open item

OS-layer FIPS validation is the one place where "free" and "validated" are in
genuine tension. Application crypto is cleanly covered by the two modules above.
A FIPS-*validated kernel* is where subscriptions appear: Ubuntu gates it behind
Ubuntu Pro, Red Hat behind a RHEL subscription. Rocky Linux is the free path —
CIQ funded the validation and released it to the community — but Rocky 8 and 9.2
are on NIST's Modules-in-Process list, and *in-process* is not the same word as
*validated*.

If an accreditor demands a validated kernel, that is an OS procurement line item
and the only place the no-commercial-limitations constraint may not survive. It
is a host question, not an architecture question. Raise it early.
