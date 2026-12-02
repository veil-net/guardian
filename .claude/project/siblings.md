# Siblings: what guardian depends on, and where to read it

anchor, traveller, and conflux are read-only (Rule 2). This file lists the
surfaces step 2 diffs against. Values in parentheses are as last observed: re-read
the source every run, and update this file when a surface moves (step 8). Each
sibling keeps its own project pack in `.claude/project/`, which is a useful map of
that repo.

## Sync (step 1)

```bash
git status --porcelain                      # guardian: must be empty
git switch main && git pull --ff-only origin main && git switch -c "maintenance/$(date +%F)"
for rb in traveller:main conflux:main; do
  r=${rb%%:*} b=${rb#*:} d=../${rb%%:*}
  [ -d "$d/.git" ] || { echo "$r: missing"; continue; }   # anchor/traveller missing: stop. conflux: skip its suite.
  [ -z "$(git -C $d status --porcelain)" ] || { echo "$r: dirty, stop"; continue; }
  echo "$r was on $(git -C $d rev-parse --abbrev-ref HEAD)"           # switch back to it in step 9
  git -C $d fetch --prune origin && git -C $d switch "$b" && git -C $d merge --ff-only "origin/$b"
  git -C $d rev-parse HEAD
done
# anchor: the commit its `latest` release was built from, which guardian's lock follows
A=../anchor; [ -d "$A/.git" ] || echo "anchor: missing, stop"
[ -z "$(git -C $A status --porcelain)" ] || echo "anchor: dirty, stop"
echo "anchor was on $(git -C $A rev-parse --abbrev-ref HEAD)"           # switch back to it in step 9
git -C $A fetch --prune --tags --force origin && git -C $A switch --detach 'refs/tags/latest^{commit}'
git -C $A rev-parse HEAD
```

All three are `github.com/veil-net/<name>`, each with one long-lived branch
(each one's `CLAUDE.md`), as guardian has: its `main` follows anchor's `latest` release,
traveller's `main`, and conflux's `latest`, built from `main`, and reads a
sibling's other branches, or a `dev-latest` build, only where the owner says so.
anchor is private: `gh` is logged in with read access,
and CI reads it with the organisation's App (`ANCHOR_APP_ID`).

## anchor: source of truth for proto, formats, policy, cuts, releases

| Surface | Where (identifiers) |
|---|---|
| Proto | `proto/anchor/v1/*.proto`, package `anchor.v1`. Guardian syncs `credentials.proto`, `lifecycle.proto` and `node.proto` and their imports (`common.proto`). The signer calls five Credentials methods: `GenerateIdentity`, `GenerateRealmRoot`, `IssueAnchorCred`, `IssueRealmCred`, `InspectCredential`. The admin nodes call `Lifecycle.Start`/`Stop` and `Node.CollectTelemetry`/`Connect`/`SetRealmCred`/`BlockPeer`/`UnblockPeer`/`ListBlocks`/`ReadPeerTaints`/`SetPeerTaints`/`ReadPeerSubnets`/`SetPeerSubnets`. Node credentials pass `caps: []` and their `taints`; sub-realm delegations pass all four powers; an admin node's standing credential passes `[CAPABILITY_TELEMETRY]` (none when the delegation withholds it) and its one random taint, and an action's credential adds the one power it needs, ten minutes long; in CLI mode an operator's control anchor (`RealmService.mintControlAnchor`) gets the powers asked for, up to a day, in a `guardian-cli-<hex>` taint. Errors are mapped by `Reason` (`anchor.errors.ts`). `PROTOC_VERSION` in anchor's `Makefile` (36.2) must equal `api/scripts/protoc.mjs`. |
| `anchord` flags | `cmd/anchord/main.go`: `-socket` (required), `-token-file` or `ANCHORD_TOKEN`, `-allow-credentials`, `-credentials-dir`, `-allow-observability` (both default true; guardian states each), `-config` (protojson `DaemonConfig`), `-v`; a usage error exits 2. The Observer is always served, gated by the credential `StartObserver` carries (identity, passphrase, realm root and chain) and the host's capture privilege; guardian never starts it. There is no sign-only flag. anchor's own cap on a control message is 64 MiB (`MaxControlMessage`); guardian's 4 MiB receive cap is its own. A daemon that is never sent `Lifecycle.Start` is a pure signer (`docs/control.md`). Bearer metadata is `authorization: Bearer <token>`. Errors carry `google.rpc.ErrorInfo`, domain `anchor.v1`, with a `Reason`. |
| Issuing | `cmd/anchord/internal/control/credentials.go` (`window()`: only `notAfter > notBefore`; windows are signed in whole seconds, and one inside a second is refused). Root `config.go`: `IssueAnchorCred`, `IssueRealmCred`, and `pinIssuing` / `ErrRealmRootPinned` (`REASON_REALM_ROOT_PINNED`). A pinned build issues only under its genesis. `pin.go` holds `pinnedGenesis`. Issuing beneath a lapsed delegation still signs and verifies as cut (`anchor.client.spec.ts`). |
| Manifests | `cmd/anchorctl/manifest.go` (`//go:build lockdown`): `manifestVersion = 1`, `kindRealm = "realm"`, `kindAnchor = "anchor"`, `checkEnvelope` (equality), time format `2006-01-02T15:04:05.000Z`, envelope base64 `StdEncoding` of JSON. `realmManifest` is `genesis`, `parent`, `pub`, `key`, `chain`, `notAfter`, `issuedAt`, and optional `severedAt`, `bootstrap`, `release` — **no `realmId`**, which guardian derives from the verified chain. `anchorManifest` includes `listenPort` (guardian writes it for genesis nodes), `useExit`/`exit`, `relay` (a pointer: guardian writes `false` on an operator's control manifest) and `lanDiscovery` (the host's call; guardian writes none). Its `realm` is the issuer's public key where `mint-anchor` writes it; guardian writes the realm ID, and nothing reads the field. Renewal fields (`renewalUrl`, `renewalToken`, `renewalAuth`, `renewalSecret`) and `guardian` are service-supplied: anchor ignores them. `release` is opaque and copied parent to child. |
| Chain and cuts | `internal/realm/realm.go`: `CheckChain`, `CutAt`, `Chain{CutDepth, NextCutNotAfter, RealmNotAfter, CredNotAfter}`, `EpochSeconds`, `CredSkew`. An expired leaf is fatal. Expired delegations cut. `internal/realm/cred.go`: `MaxChainDepth`, `PathLen`, and the caps `CapTelemetry`/`CapSubnets`/`CapBlock`/`CapTaint`/`CapAll` (`CapMember = 0`). There is no lifetime bound. Proto: `Capability` enum, `InspectCredentialResponse.cut_depth`/`next_cut_unix_nanos`. Events: `EventRealmIsolated`/`EventRealmRejoined`. |
| Blocks | `block.go`: a block is taken only for a target whose realm `StandingOf` can prove, which today means a member has met it, so `realm-control.service.ts` connects the admin node to the target first. A node that is off and unmet cannot be blocked (`docs/compliance.md` gap; flagged to anchor: accept the chain guardian holds as the proof). Re-check each run, and if anchor takes a presented chain, send it and close the gap. |
| Realm policy | `internal/realm/policy.go`: `Standing{Path, CutDepth}`, `joined`, `RelationTo`, `MayConnect`, `MayRelayFor`, `MayExchangeData` (same realm only) |
| Lifetimes | no maximum anywhere. The CLI default is 30 days (`cmd/anchorctl/credentials.go` `defaultCredDays`). Guardian's 90-day node window is its own choice. |
| Capabilities vs the design | anchor has no `CapAdmin` and no stop order: `CAPABILITY_BLOCK` (lifted by `unblock`), `_TELEMETRY`, `_TAINT`, `_SUBNETS`, `_ALL`. Guardian's mapping: nodes carry none; sub-realm delegations carry `_TELEMETRY`, `_BLOCK`, `_TAINT`, `_SUBNETS`; admin nodes carry `_TELEMETRY` standing and one of the others for ten minutes around an action; with console control off, an operator's control manifest carries the powers asked for, for at most a day. Flag a new capability, and any change to what an order carries. There is no telemetry secret in anchor any more; guardian keeps one per `context.md` and it is a field conflux ignores. |
| Telemetry | `metrics.go` (`anchor_*`). Guardian queries seven in `api/src/observability/telemetry.service.ts`: `anchor_connections`, `anchor_peers_known`, `anchor_relay_circuits`, `anchor_reachability`, `anchor_overlay_mtu_bytes`, `anchor_neighbors`, `anchor_routes_served` — check each still exists. `observability.proto` `ExportConfig`. `api/src/observability/node-metrics.catalogue.ts` charts every one of `metrics.go`'s constants — diff the two each pass (`grep -oE '"anchor_[a-z0-9_]+"' metrics.go` against the catalogue) and add any new name. Flow records (`anchor.observed_flow` in `cmd/anchord/internal/export/observed.go`, recorded only while the observer runs; `anchor.circuit` in `circuits.go`) feed the collector by attribute name, and the observed flows the PQC inventory (`api/src/inventory/inventory.ingest.ts` reads the attributes, `inventory.risk.ts` the verdict values: `key_exchange`, `standing`, `lagging`, `tls.protocol.version`, `tls.cipher`, the SSH kex; diff them against `internal/inspect/facts.go` and `registry.go` each pass): `transform/overlay` maps the overlay's observed flows into guardian's own `anchor.flow.*` keys and `signal_to_metrics/flows` counts them and the circuits. Check every attribute both read still exists with the same meaning and value set (`source` `overlay`\|`interfaces`, `role` `client`\|`server`\|`forwarded`\|`unknown`), and the `anchor.circuit.*` names. The observer's own three metrics (`anchor_observed_flows_total`, `anchor_observed_flows`, `anchor_observe_capture_dropped_total`) are in `cmd/anchord/internal/observer/observer.go`, not `metrics.go`: diff them too. `tls.cipher` is the IANA name of every assigned suite (`0x%04X` only for an unassigned one), and a TLS 1.2 flow's `group` is its key-exchange family (`ecdhe`, `dhe`, their `_psk` forms, `rsa`, `rsa_psk`, `ecdh`, `dh`, `*_anon`, `psk`, `krb5`, `srp`, `eccpwd`, `null`) wherever no curve was read (`tls12KeyExchange` in `internal/inspect/tls.go`); `inventory.risk.ts` reads the family off `tls.cipher` the same way, never off the group, so check its `keyExchangeFamily` still matches `tls12KeyExchange` case for case. The protocol names (`Protocol*` in `internal/inspect/facts.go`: `tls`, `dtls`, `quic`, `ssh`, `ikev2`, `openvpn`, `wireguard`, `dns`, `esp`, `icmp`) are the console's `PROTOCOLS` (`app/components/console/inventory/vocabulary.tsx`) and the CBOM's (`inventory.cbom.ts`): diff them each pass, and `Verdict()` there for what each one's verdict means. The application names (`network.protocol.name`, anchor's `App`: the names `internal/inspect/plain.go` and `openings.go` return) are `api/src/inventory/app-protocols.ts`'s `NAMES` and the console's `APP_PROTOCOL` (`vocabulary.tsx`, from which `APP_PROTOCOLS` is what the inventory's Protocol filter always lists): diff all three each pass; which of them have an encryption of their own, unread (`OWN_ENCRYPTION`), follows each opening's `plain=false` there, but for MySQL, whose SSLRequest goes on to TLS (`isMySQLSSLRequest`). The observer exports nothing while its credential has lapsed. Telemetry pull is an order needing `CAPABILITY_TELEMETRY`, same realm only — guardian's admin nodes send it (`api/src/observability/in-band.telemetry.ts` reads `CollectTelemetryResponse` and the unlabelled samples `anchor_neighbors`, `anchor_relay_circuits`); check the response shape, the `REASON_ORDER_*` reasons and the cut-tree rule (`docs/hierarchy.md`) still hold. Compare with `prometheus/prometheus.yml`, `collector/config.yaml`, and `docs/observability.md`. |
| Releases | `Makefile`: `release` (garble `-literals`, `-X github.com/veil-net/anchor.pinnedGenesis=<pin>`, lockdown `anchorctl`, plain `anchoradmin`, outputs `$(RELEASE)/<prog>-<os>-<arch>`), `GENESIS_DIR`/`genesis.pin` (the **mint rule**), `DIST_TARGETS`, `dist` (unpinned, lockdown `anchorctl`; `DIST` must be a path inside anchor — guardian uses `.bin/guardian-*`, which is gitignored). `.github/workflows/release.yml` publishes only when anchor's owner asks, of a tree anchor's CI passed: a dated tag and `latest` from `main` (pinned from the repo variable `GENESIS_PIN`), or the pre-release `dev-latest` from another branch (`GENESIS_PIN_DEV`); there is no `shelf` any more. `GENESIS_DIR` and `RELEASE` are paths relative to anchor's root. guardian builds its CI pair with `make release GENESIS_DIR=<ci/tree>` (`ci/anchor-pair.sh`) and takes no anchor release: its deployments run the pair conflux carries. `scripts/client-is-locked.sh` (a non-zero exit and `unknown command "root"`; anchorctl's own exit for it is 2, which `setup.sh` and `api/Dockerfile` require). |
| Docs | `docs/hierarchy.md` (chains, cuts, pinning), `docs/operations.md` (manifests, renewing, when a realm above lapses), `docs/control.md`, `docs/security.md`, `docs/observability.md`, `docs/build.md`, `docs/ci.md` (releases and branches) |

## traveller: source of truth for the guardian-facing API and the credential

**Routes a guardian calls.** There is no global prefix and no versioning
(`api/src/main.ts`).

| Route | Contract |
|---|---|
| `POST /guardians/:id/delegation` | `api/src/guardian/guardian.delegation.controller.ts`. `@Public()`, no body. `Authorization: Bearer <guardianId>.<secret>` (the credential's `renewalToken` verbatim). The id is 20 alphanumerics and must equal `:id`. **200** `GuardianDelegationResponseSchema` (`dto/guardian.credentials.dto.ts`): `{chain: base64, link: base64, notAfter: ISO, severedAt: ISO\|null, bootstrap: string[]}`; guardian verifies and adopts `chain`, stores `bootstrap`, ignores `link`. Signed at the guardian's current tier, so a downgrade narrows `pathLen`. **400** malformed bearer, the token not naming `:id`, or an encoded `/` in the path. **403** `Not renewable` (every refusal). **409** alpha ghost realm missing. **429** 60/min per client network (`CF-Connecting-IP`, an IPv6 address cut to its /64) with `Retry-After`. **5xx** daemon, Firestore or Stripe errors. Guardian's client: `guardian.service.ts` `renewDelegation`, tested against `guardian.service.spec.ts`'s stub and the e2e `traveller-stub.mjs`. |
| `GET /anchor/release`, `GET /anchor/release/:name` | `api/src/release/release.controller.ts`, public. The credential's `release.manifestUrl` points here: anchor's release (anchord and anchorctl, and a `manifest.json` with the pin) that traveller stages. Guardian takes conflux from conflux's GitHub releases and must never need these. |
| presence, telemetry | none exist for guardians (`docs/guardian.md`, "There is no telemetry route for a guardian"). Re-check every run. A new guardian-facing route is a contract change to adopt as optional and failure-tolerant. |

**The credential.** `GuardianCredentialsSchema` in
`api/src/guardian/dto/guardian.credentials.dto.ts`, minted by
`GuardianService.credentials()` in `guardian.service.ts`:

- `formatVersion: 1`, `kind: 'realm'`
- `guardianId`, `guardianName`, `tier` (`tier0`–`tier3`; `pathLen` from
  `guardian.tier.ts` `GUARDIAN_TIER_LIMITS`)
- `realmId`, `genesis` (hex), `parent`, `pub`, `key`, `chain` (base64)
- `notAfter`, `severedAt`, `bootstrap[]`
- `renewalUrl` (`${API_PUBLIC_URL}/guardians/<id>/delegation`), `renewalToken`
  (`<id>.<secret>`)
- `release{manifestUrl, channel, tag, commit, pin, binaries[{name, program, os, arch, bytes, sha256}]}`:
  not read (`guardian.credential.ts`): guardian runs the conflux release of its own
  channel, its pin proven against `genesis` (`ConfluxPin`)
- `issuedAt`

The window is `min(now + 30d, periodEnd)` (`anchor/anchor.lifetime.ts`
`CREDENTIAL_DAYS`); a renewal before the period rolls over returns the same
date, which the scheduler handles by retrying just after `notAfter`. The schema
requires the renewal pair. An offline credential with no pair and a long
lifetime isn't expressible in traveller today. Guardian accepts one anyway
(Rule 3's relaxation), and the gap is flagged as a coordinated change for
traveller.

**Conventions guardian mirrors.** Diff these and carry fixes over:

| traveller | guardian counterpart |
|---|---|
| `api/src/anchor/anchor.daemon.ts` (spawn, token file `wx` 0600, backoff restart, `reclaimOrphan`, SIGTERM then SIGKILL) | `api/src/anchor/anchor.daemon.ts` |
| `api/src/anchor/anchor.client.ts` (one grpc-js channel, keepalive, bearer interceptor, per-call deadline) | `api/src/anchor/anchor.channel.ts` (the channel, keepalive, interceptor, 4 MiB receive cap where traveller has none) + `anchor.client.ts` |
| `api/src/anchor/anchor.errors.ts` (`mapGrpcError`, `anchorReason`) | `api/src/anchor/anchor.errors.ts` |
| `api/scripts/{proto-lock,proto-sync,proto-gen,proto-check,protoc}.mjs`, `api/proto/anchor.lock.json`, scripts `proto`/`proto:sync`/`proto:check` | the same five scripts and lock. Guardian locks the import closure of its three roots (`ROOTS`) where traveller copies everything, and records no local `syncedFrom` path. Only `proto:sync` writes `proto/`. |
| `api/scripts/anchor-build.mjs` (unpinned test pair into gitignored `api/bin/`; `--pin` relinks for a run's genesis) | none: guardian runs a pair pinned to its CI tree (`ci/anchor-pair.sh`, `reference.md`, Binaries) |
| `api/src/release/` (`anchor.release.ts`, `release.updater.ts`, `release.service.ts`, `release.controller.ts`: anchor's release), `api/scripts/release.mjs` (`stage`, `manifest`), the `api/Dockerfile` `release` stage, `setup.sh`'s channel | `api/src/conflux/` (the same, plus `conflux.pin.ts`: guardian proves the pin from its credential's genesis rather than an env var, and its routes are signed-in rather than public), `api/scripts/conflux.mjs`, `api/Dockerfile`, `setup.sh` |
| `.github/scripts/branch-flow.sh` and its workflow (and `back-merge`, which guardian has none of) | the same layout, and branch-flow's anchor-released check (`anchor_status`, `ANCHOR_TOKEN`). The rest is conflux's (`scripts/branch-flow.sh` and its `branch-flow.yml`): branch-flow on `pull_request_target`, judging from a checkout of the base with the head's commit read as data (`HEAD_SHA`). No repository keeps a back-merge now: each has one long-lived branch. The base-moved check (`BASE_FROM`) is guardian's own, and so is refusing a head its checkout lacks: guardian refuses a fork's pull request before reading the head and fetches nothing, as conflux's now does too |
| `setup.sh` (`step`/`info`/`skip`/`warn`/`die`, idempotent, `umask 077`, atomic `secrets/.env`); the lockdown probe is in each release module (`checkHostPair` there, `extractPair` here) | `setup.sh` |
| `script-build-fips-nodejs.sh` + `node-fips/Dockerfile` (Node version and the Active LTS check, OpenSSL versions, Debian base — both on trixie — uid, the FIPS self-test, the not-pushed warning) | `build-node-fips.sh` + `node-fips/Dockerfile` |
| `.github/workflows/ci.yml`'s anchor checkout at the lock commit with the App token | `ci.yml`'s `anchor` job, which builds the pinned pair instead (`ci/anchor-pair.sh`) |
| `.claude/project/{workflow.md,reference.md,binaries.sh}` | this pack |

Traveller's docs: `docs/guardian.md` (routes, tiers, renewal artifacts),
`docs/release.md`, and `docs/auth.md` (public routes, machine token, rate
limits).

## conflux: the other half of `docs/contracts/guardian-node.md`

| Surface | Where |
|---|---|
| Manifest import | `internal/cli/enrol.go` (`conflux enrol --manifest FILE\|- [--api URL] [--ipv4 A]`, no taint flag, root required; refuses an expired manifest; empty taints on an issued credential are the realm's default compartment, `importedTaints`). `internal/enrol/manifest.go` (`Decode`: padded `StdEncoding` only, `formatVersion` == 1, `kind == "anchor"`, required `identity`/`genesis`/`chain`; `WithRenewal` rewrites `chain`, `notAfter`, `issuedAt`, `bootstrap`, and drops `severedAt`, which guardian writes into no node manifest). `internal/enrol/auth.go` (`renewalAuth` `anchor-id`\|`node-secret`, `renewalSecret`; no renewal fields = fixed-term). The manifest goes to `anchorctl start`, so anchor fields such as `listenPort` apply unless conflux's config overrides them. |
| Renewal | `internal/enrol/client.go` `Renew`: `POST <renewalUrl>`, body `{anchorId, taints}` (always, `[]` for none), bearer for `node-secret`, https only (`CONFLUX_ALLOW_INSECURE_API=1` for tests), same host as the API base, 30 s timeout, 1 MiB cap, same-host https redirects, at most two (`maxRedirects = 3` counts the first request), and a `Date`-header clock-skew check. Response `{chain (padded base64), notAfter (RFC 3339), bootstrap?}`; a renewed bootstrap list is validated all or nothing (`ValidatePeers`). `internal/daemon/renewal.go`: at 2/3 of `issuedAt..notAfter` (`renewAt`), at a start only when due or when the clock is skewed past ten minutes, a failure retried after a minute (`minSleep`), and a check at least every six hours (`maxSleep`); guardian's throttle (10/min for each node from each address, 100/min per address) is sized against the minute. |
| Export block | `internal/config/export.go` (`Export`, `Secret`, strict `UnmarshalJSON` that refuses unknown fields, `Validate`: endpoint host:port). Taint grammar (`ValidateTaint`: no comma, `+`, `@`, space or non-printing; ≤ 64 bytes; ≤ 32) and `ipv4` rules (IPv4 only, global unicast, not `/0`, not in `198.18.0.0/15`) are in `internal/config/spec.go`. `ValidatePeer`/`ValidateAnchorID` there are what `isPeer` in `conflux-node.manifest.ts` mirrors. |
| The operator's CLI (CLI mode) | `internal/cli/cli.go` (conflux's verbs; every other word goes to the embedded anchorctl, `internal/cli/passthrough.go`, over conflux's own socket and token, so as root), `docs/commands.md` "Realm control" (`connect`, `block`, `unblock`, `blocks`, `taints`, `subnets -set '*'`, `telemetry` pass through), fixed-term enrol (`internal/enrol/auth.go` `FixedTerm`: no `renewalUrl`, `renewalAuth` or `renewalSecret`; `internal/cli/enrol.go` refuses an expired one, a `renewalAuth` with no URL, and any node that already holds a manifest), `up --no-ipv4`, `uninstall --yes`. guardian's control manifest (`controlManifest`, contract §8) needs nothing more; the release of each channel must carry all of it, which `93-cli-control` proves on the system suite's build of it. |
| The observer | `internal/cli/observe.go`: `conflux up --observe` (also `--observe-loopback`, `--observe-hide-names`, `--no-observe`), which flows nodes are brought up with. `--observe` alone records but keeps `export.flows` off, so a node commissioned without flows sends nothing; `--export HOST:PORT` (`chooseExport`) turns flows on and keeps the manifest's headers and CA, which is why the console gives such a node `sudo conflux up --observe --export <GUARDIAN_OTLP_ENDPOINT>` (`observeCommand`); the observer sees the host's interfaces and the anchor's overlay and has no overlay-only mode. anchor's `anchor.observed_flow` record (`cmd/anchord/internal/export/observed.go`) is what `collector/config.yaml` reads: `anchor.observed_flow.{source,role,to_server.*,to_client.*,server.ip,client.ipv4,server.ipv4}`, `client.address`, `server.port`, `network.transport`, `anchor.peer`. |
| The certificate toolkit | `docs/cert.md` and `internal/cli/cert*.go`, `internal/pki/` (`show.go` `Shown`, `verify.go` `Result`, `tlsprobe/probe.go` `Report`, `ca/ca.go`: the directory's files, `issued/<lowercase hex>.pem`, `index.json`, the `.lock`, `checkDir`'s owner and mode). Guardian's `api/src/pki/pki.tool.ts` mirrors those JSON shapes and the exit codes (0, 1 refused, 2 usage, 3 check failed, 70 not FIPS), passes passphrases by `--passphrase-env`/`--p12-passphrase-env`, and `pki.workspace.ts` the directory's file names. Diff the shapes, the flags guardian passes (`ca init/issue/revoke/crl`, `genkey`, `req`, `show`, `verify`, `p12 export`, `probe`) and the toolkit check (`cert ca help`) each pass. Since 1.1.0; `latest` (1.0.0) has none. |
| Layout (1.2.0) | Everything on a machine under one root, `/var/lib/.conflux` on Linux (`internal/paths`: `conflux.json`, `manifest.b64`, `state.json`, `anchord.json`), no `CONFLUX_DIR`; 1.1.0 kept `/etc/conflux`, `/var/lib/conflux`, `/run/conflux`. `uninstall --yes` leaves none of it. `conflux anchorctl` with `-socket` or a help flag runs anchorctl from memory and writes nothing; `conflux observe` runs the observer alone under the machine's credential. |
| Build and releases | `make build` gives `bin/conflux`, embedding whatever pair is in `anchor/bin/`, each binary whole (`anchor/bin_<os>_<arch>.go`): guardian cuts the pair out of the build by those digests (`extractPair`), since no command writes it; `ci/conflux-build.sh` puts the CI pair there and builds, in Go's image. Releases: `latest` (from `main`, anchor's `latest` embedded) and the pre-release `dev-latest` (from `dev`, anchor's `dev-latest`), each with `conflux-<os>-<arch>[.exe]` and `SHA256SUMS`, and `target_commitish` the commit built. `conflux version` names the embedded pair's digests, which guardian's staging and `ci/conflux-build.sh` check. Only gitignored build output may change in `../conflux`. |
| Docs | `docs/credentials.md` ("A guardian-issued credential"), `docs/commands.md` (`conflux enrol`), `docs/testing.md` (guardian's `conflux.e2e-spec.ts`) |

Diff every field and behaviour in `docs/contracts/guardian-node.md` against these
files in both directions. Fix guardian's side and the doc. Flag anything that
needs conflux to change.
