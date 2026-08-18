# Deployment

## Scope boundary

Guardian ships a **stack**, not a host. The division is deliberate and stated
here so nothing falls between the two.

| Guardian provides | The deployer provides |
|---|---|
| Container images and their crypto | FIPS-mode kernel with a validated module |
| Application-layer TLS and audit emission | Encrypted volumes (LUKS/dm-crypt) |
| Realm configuration and RBAC | PKI trust chain for smartcard issuers |
| Compose topology and network isolation | NTP / time sync |
| Jurisdiction profiles | SIEM / syslog endpoint |
| Secrets generation and internal PKI | Host firewall and ingress TLS |

Everything in the right-hand column is a **prerequisite**, not a default. The
stack cannot verify most of them. An accreditation that assumes they are handled
because the stack starts cleanly is mistaken.

## Host prerequisites

### 1. FIPS mode — read this before deploying

Containers inherit the host kernel's FIPS mode but carry their **own** userspace
OpenSSL. A container landing on a FIPS-mode host without FIPS modules inside the
image will have OpenSSL try to load a provider that is not there, and
cryptographic operations **fail outright**.

This stack's Node images carry their own validated provider **when built on the
FIPS base**, which is opt-in — see `NODE_BASE` below. On the default stock base
they do not, which is fine on an ordinary host and is exactly the case to test
before deploying onto a FIPS-mode one. Any image you add must either carry a
provider or be explicitly opted out with `OPENSSL_FORCE_FIPS_MODE=0` plus a
documented justification.

**Test on a FIPS-mode host before declaring the deployment ready.** See
[fips.md](fips.md#containers-do-not-inherit-host-crypto).

### 1a. The `/tmp` mount must allow execution

Related, and found the hard way. BouncyCastle FIPS 2.x extracts a native JNI
probe library (`libbc-probe.so`) into `/tmp` and `dlopen()`s it during provider
self-test. Docker tmpfs mounts default to `noexec`, which makes Keycloak fail at
startup with:

```
Unexpected error when configuring the crypto provider:
  org.keycloak.crypto.fips.Fips1402StrictCryptoProvider
/tmp/bc-fips-jni.../libbc-probe.so: failed to map segment from shared object
```

`docker-compose.yml` therefore mounts Keycloak's `/tmp` as
`mode=1777,exec`. Removing `exec` there silently disables strict FIPS by
preventing the container from starting at all. If your host or runtime enforces
`noexec` on all tmpfs, Keycloak cannot run in strict FIPS mode there.

### 2. Encrypted volumes (SC-28)

Three volumes hold data that must be encrypted at rest:

| Volume | Contents |
|---|---|
| `pgdata` | Both databases — identity store and control-plane state |
| `pgaudit` | Audit records |
| `keycloak-data` | Realm state, keys |

LUKS/dm-crypt with AES-XTS satisfies SC-28 and runs through the kernel's
validated crypto module. This is the normal way the control is met, and the
reason the stack does not use database-level TDE — see
[architecture.md](architecture.md#database-stock-postgresql).

Confirm with your accreditor **in writing** that volume encryption is accepted.
If they require database-level TDE instead, the design changes.

### 3. Time sync

JWT `exp` validation and certificate validity both depend on accurate time.
Drift produces intermittent authentication failures that are miserable to
diagnose. NTP is not optional.

### 4. PKI trust

For smartcard authentication, the issuing CA chain for your cards must be
imported into the Keycloak truststore. Agency-supplied.

### 5. Log shipping

Audit records are written to the `pgaudit` volume and Keycloak's event store with
restrictive modes. Shipping them to a SIEM, and the tamper-evidence that
implies, is your integration.

### 6. Ingress

The stack binds to `127.0.0.1` by default. Publishing to `0.0.0.0` is a decision
for whoever owns the host firewall. Change `GUARDIAN_BIND_ADDR` and
`KEYCLOAK_BIND_ADDR` in `.env` deliberately, not by habit.

**The VeilNet services are the exception, and they bind to `0.0.0.0`.** A leaf
node conflux clients cannot reach, or a STUN server that can only see the host
itself, is not one — so the default there is reachability, narrowed with
`NATS_BIND_ADDR` and `TURN_BIND_ADDR` where the host firewall is not the control
being relied on. They are also the only services needing outbound access: the
leaf dials the traveller on 7422, and nothing dials in. See
[veilnet.md](veilnet.md#ports).

### Resource minimums

| Service | Reserved | Limit |
|---|---|---|
| postgres | 512M | 2G |
| keycloak | 768M | 2G |
| api | 256M | 1G |
| app | 256M | 1G |
| nats *(veilnet)* | 128M | 1G |
| coturn *(veilnet)* | 128M | 512M |

Roughly 2 GB reserved, 6 GB ceiling, plus host overhead. Keycloak in strict FIPS
is noticeably heavier at startup than in default mode.

## First run

```bash
# 1. Secrets, PKI, BCFKS keystores, realm rendering.
#    Add --credential ./guardian-credential.b64 to join VeilNet: it unpacks the leaf
#    node's config and turns on the guardian compose profile. See veilnet.md.
./setup.sh --profile us-dod --mode standalone

# 2. Bring it up.
docker compose up -d --build
```

**FIPS is opt-in and the default base is stock Node**, so the stack builds on
any host without first compiling one. Opting in is a separate release job,
because it compiles OpenSSL and Node from source and takes 30-60 minutes:

```bash
./build-node-fips.sh --tag guardian/node-fips:24.19.0 --push
```

Then set `NODE_BASE` in `.env` and re-run setup.sh. It checks the image is
present or pullable and stops if it is not; it never builds one, so a deployment
can be timed. Keycloak runs in strict FIPS regardless of this choice.

### What setup.sh does

1. Preflight — docker, compose, openssl, python3
2. Generates nine secrets under `./secrets/` (never environment variables —
   anything that can inspect the container or read a crash dump can read env).
   Files are mode 0444 inside a 0700 directory. Compose outside swarm ignores
   the `uid`/`gid`/`mode` fields on file-based secrets, so a 0400 file arrives
   in the container still owned by the host user and is unreadable to uid 999
   (postgres), 1000 (keycloak) or 10001 (node). The directory mode is the
   host-side control
3. Builds an internal CA (P-384, `pathlen:0`) and issues server certificates
4. Stages TLS material into named volumes with correct **in-container**
   ownership — Postgres refuses to start unless its key is mode 0600 owned by
   the database uid, which a host bind-mount cannot satisfy
5. Builds the Keycloak image and generates BCFKS keystores using its BC-FIPS
   provider (the host's `keytool` has no such provider). Also emits a PKCS12
   copy of the truststore for the `kcadm` CLI, which does not register the
   BC-FIPS provider and cannot read a BCFKS store
6. Renders the realm from the chosen profile, failing hard on any unresolved
   placeholder, and validating the JSON before writing it
7. Checks the image `NODE_BASE` names is present or pullable when it opts into
   FIPS, and reads the `node` uid off it for the app's cache mount. It never
   builds that image — see `build-node-fips.sh`
8. Unpacks the guardian credential when `--credential` is given — validating every
   field before writing any of them, staging the leaf node's config and
   credential into a volume, and enabling the `guardian` compose profile. Renders
   `turnserver.conf` and issues coturn's certificate either way, so joining
   later is one command rather than two
9. Writes `.env`

It is idempotent. Re-running after a profile change re-renders only the realm.
`--force` regenerates secrets and PKI, which invalidates existing sessions.

## After first run

1. Sign in to Keycloak as `bootstrap-admin` with the password `setup.sh` printed
2. **Create the real break-glass admin, verify it works, disable
   `bootstrap-admin`** — see [identity.md](identity.md#break-glass)
3. Configure smartcard auth: `./keycloak/scripts/configure-x509.sh`
4. Import the smartcard issuing CA into the Keycloak truststore
5. Point audit shipping at your SIEM
6. Exercise the break-glass path with the IdP unreachable

## Air-gapped install

The stack is built to run with no outbound network, but **the build is not**.
Building pulls base images, BC-FIPS jars from Maven Central, and OpenSSL and Node
tarballs.

Build on a connected host, then transfer:

```bash
docker save \
  guardian/keycloak:26.7.1 \
  guardian/postgres:18.6 \
  guardian/api:0.1.0 \
  guardian/app:0.1.0 \
  guardian/nats:2.14 \
  guardian/coturn:4.7 \
  guardian/node-fips:24.19.0 \
  | zstd -19 -o guardian-images.tar.zst
```

Include `guardian/node-fips` only where the deployment opts into FIPS, and the
two VeilNet images only where it joins VeilNet — neither is built by default.

On the target: `zstd -d -c guardian-images.tar.zst | docker load`, then
`./setup.sh` and `docker compose up -d` with `--build` omitted.

**The guardian credential transfers separately, and by hand.** It is the deployment's
enrolment and carries live key material, so it belongs with the secrets rather
than with the images — see [veilnet.md](veilnet.md#the-guardian-credential).

Generate an SBOM per image at build time and transfer it with the credential —
`docker sbom` or `syft`. An air-gapped site cannot regenerate it later.

## Verifying a deployment

```bash
# FIPS active in the Node layer
docker compose exec api node -e "console.log(require('crypto').getFips())"   # 1

# Validated provider loaded
docker compose exec api /opt/openssl/bin/openssl list -providers

# Keycloak in strict FIPS
docker compose logs keycloak | grep -i fips

# Postgres TLS enforced
docker compose exec postgres psql -U postgres -c "SHOW ssl;"                 # on

# Plaintext rejected (should fail)
docker compose exec postgres psql "postgresql://guardian@postgres/guardian?sslmode=disable"

# Audit is producing records
docker compose exec postgres ls -la /var/log/postgresql/
```

## Backup

Both databases live in `pgdata`. At minimum:

```bash
docker compose exec postgres pg_dumpall -U postgres | gzip > backup.sql.gz
```

Back up `./secrets/` **separately and under different custody**. Losing the
internal CA means reissuing all service certificates; losing
`keycloak_keystore_password` means the keystore is unreadable. A backup that
contains both the database and the keys protecting it is a single point of
compromise.

## Upgrades

1. Read the upstream release notes, particularly Keycloak's — realm migrations
   are one-way
2. Back up `pgdata` and `./secrets/`
3. Update the pinned **digest** in the relevant Dockerfile, not just the tag
4. Rebuild, bring up one service at a time, verify health
5. Regenerate the SBOM

Keycloak runs Liquibase migrations on first start after an upgrade. The
healthcheck allows a 120-second start period for this; a large realm may need
more.
