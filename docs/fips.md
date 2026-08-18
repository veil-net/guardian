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
./build-node-fips.sh --tag guardian/node-fips:24.19.0 --push   # release job
# NODE_BASE=guardian/node-fips:24.19.0                          # in .env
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
difference is one line in `.env`.

## The claim, precisely

**Guardian's application-layer cryptography runs through CMVP-validated
modules.** The host's kernel-level FIPS posture is the deployer's
responsibility and is not claimed here — see [deployment.md](deployment.md).

That split matters because FIPS validation attaches to a **module**, not to an
operating system. NIST SP 800-53 SC-13 asks that cryptographic operations run
through a validated module. Two free, validated modules cover this stack:

| Module | Certificate | Covers | Licence |
|---|---|---|---|
| OpenSSL FIPS Provider 3.1.2 | **#4985** (140-3), valid to **2030-03-10** | Node, Postgres | Apache 2.0 |
| Bouncy Castle BC-FJA | FIPS 140-3 certified | Keycloak (JVM) | **MIT** |

BC-FIPS being MIT was the single biggest risk to the no-commercial-limitations
constraint. A FIPS-certified crypto provider that turned out to be commercially
licensed would have sunk the whole approach. It is not: the FIPS jars are MIT,
free for open-source and commercial use. Keyfactor sells support, not the
library.

## The September 2026 deadline

**FIPS 140-2 sunsets on 21 September 2026.**

The older OpenSSL FIPS providers — 3.0.8 and 3.0.9, certificates **#4282** and
**#4811** — are 140-2 and expire on that date. Anything still built against them
is validated only until then.

This stack pins **OpenSSL FIPS Provider 3.1.2, certificate #4985**, which is
140-3 and valid to March 2030. `node-fips/Dockerfile` states this in a comment
at the top so nobody "helpfully" bumps it to a 3.0.x provider.

## Why two OpenSSL versions in one image

`node-fips/Dockerfile` builds two OpenSSL trees, which looks redundant and is
not:

- **3.5.7** provides `libcrypto`/`libssl` — the current, patched library Node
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
`node:24-bookworm-slim` cannot do FIPS crypto no matter how it is configured.
Node must be built with `--shared-openssl --openssl-is-fips` against an OpenSSL
built with `enable-fips`.

Three options were considered:

| Approach | Licence | Verdict |
|---|---|---|
| Chainguard `node-fips` | **Paid** — FIPS is an enterprise tier | Fails the constraint |
| Minimus | Catalog opened free June 2026 | Viable, but a vendor in the supply chain |
| **Build our own** | Apache 2.0 | **Chosen** |

`node-fips/Dockerfile` is roughly 30 lines of real content, has no vendor in the
supply chain, and we control the pin. It takes 30–60 minutes to build because it
compiles OpenSSL and Node from source — which is why `build-node-fips.sh` is a
release job rather than a deployment step. Build it once, push it to your
registry, and reference it by digest.

That script verifies before it pushes, and the check it makes is the only one
that means anything: `crypto.getFips()` returns 0 on a stock image *and* on this
one, and `crypto.setFips(true)` succeeds on both — Node flips OpenSSL's flag
whether or not a validated provider is behind it. What distinguishes the image
is `process.config.variables.node_shared_openssl`, false in every official build
and true only when Node was configured against a shared OpenSSL, which is what
makes loading `fips.so` possible at all. An image failing that check is refused
rather than pushed: an ordinary Node image wearing the `node-fips` name is worse
than not having one.

## Keeping the surface small

The Node layer's cryptographic surface is **two operations**: TLS, and JWT
signature verification. (A third appears under the `guardian` profile — see
below.)

That is deliberate. Keycloak owns every credential, so the API never hashes a
password, never runs a KDF, never stores a key. Password hashing — the operation
where FIPS actually bites, because argon2 and bcrypt are *not* approved and
PBKDF2 is the only sanctioned option — happens entirely inside Keycloak, where
BC-FIPS handles it.

A small surface is what makes this auditable. "Our Node services do TLS and
verify signatures, both through a validated provider" is a sentence an assessor
can check. A sprawling crypto surface across application code is not.

### What VeilNet adds to that surface

Enrolling in VeilNet widens it, and the additions are worth stating plainly
rather than leaving for an assessor to find. Both are confined to the `veilnet`
profile: a deployment that does not join has the two-operation surface above.

| | Operation | Position |
|---|---|---|
| NATS user JWTs | **Ed25519 signing**, in `@nats-io/nkeys` | Approved under FIPS 186-5, but performed by a pure-JavaScript implementation, so it is **outside** the validated provider |
| TURN credentials | **HMAC-SHA1**, via `node:crypto` | Approved under SP 800-131A, and inside the validated provider |

The first is an **accepted exception**, and the reasoning is worth stating in
full because an assessor will ask.

NATS's protocol fixes the algorithm. An nkey *is* an Ed25519 key pair, the
server verifies signatures over exactly that, and there is no negotiation to
steer toward the validated module — the choice is to speak NATS or not to. The
implementation is likewise not Guardian's: `@nats-io/nkeys`, `@nats-io/jwt` and
`@nats-io/transport-node` are the official NATS.io client libraries, and the
leaf node is the official `nats-server` image. Substituting a bespoke
implementation to route the signature through OpenSSL would trade a supported
upstream component for one this project maintains alone, against an
authentication mechanism whose correctness the whole fabric depends on. That is
the worse position, not the better one.

What limits the exposure: these signatures authenticate NATS connections and
protect nothing at rest. The transport underneath is still TLS through the
validated provider, no key material Guardian holds is derived from them, and
the whole surface disappears with the `guardian` profile.

So: do not describe the Node layer as *wholly* validated once VeilNet is
enabled. Describe it as validated except for NATS connection authentication,
which is upstream NATS.io using the algorithm its protocol mandates.

HMAC-SHA1 is the lesser item and is not a defect. coturn's REST credential
scheme specifies it and both ends must compute the same value; the SHA-1
weaknesses that retired it for signatures are collision attacks, which do not
apply to a keyed MAC. SP 800-131A continues to allow HMAC-SHA-1 for
authentication with a key of at least 112 bits — Guardian's is 256.

## Password hashing

PBKDF2-HMAC-SHA512 at 210,000 iterations, set in the realm password policy:

```
hashAlgorithm(pbkdf2-sha512) and hashIterations(210000)
```

Argon2 is the cryptographically better algorithm and is **not usable here** —
it is not FIPS-approved, and the IETF/NIST process has not concluded. Bcrypt and
scrypt are likewise unapproved. PBKDF2 is the only sanctioned option under
FIPS 140-3, mapping to SC-13. Iteration count follows NIST SP 800-132 guidance
for SHA-512 (SHA-256 would require 600,000).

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
Every image in this stack either carries its own validated provider or must be
explicitly opted out with `OPENSSL_FORCE_FIPS_MODE=0` and a documented
justification.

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
docker compose exec api node -e "console.log(require('crypto').getFips())"   # 1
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
