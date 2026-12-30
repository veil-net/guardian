# Project context: authoritative

This file holds the design intent, the threat model and the design references.
It is authoritative: where guardian's code or docs disagree with it, fix them to
match, and where the right answer is unclear, flag it in the end-of-run summary.
A maintenance run never edits this file. If something here looks wrong or
outdated, propose the change in the summary. It changes only when the user says
so.

## Design intent

Guardian is a self-hosted control plane, deployed as a Docker Compose stack, built
to be deployable into defence and government environments under US DoD, Australian
ISM, and UK NCSC baselines. It uses only permissively licensed open-source
components (Apache 2.0, MIT, the PostgreSQL licence, BSD) with no copyleft, no
forks, and no paid tier anywhere.

- **What it runs:** the operator's own subtree of an anchor realm tree.
  - **Guardian realm:** a realm root whose private half guardian holds, sealed in
    Postgres, delegated from the genesis tree (beneath traveller's `ghost-vpn`
    realm). Nodes in this realm are genesis nodes: publicly reachable, the
    bootstrap list in every manifest, relaying and collecting for everything
    beneath, and carrying no user data.
  - **Sub-realms:** delegated beneath it. Each is flat, and its nodes are
    members. Sub-realms may reuse address ranges.
  - **Nodes:** commissioned in advance into each realm. A node is
    commissioned, never enrolled: guardian serves no enrolment route. The
    operator hands each node one manifest file to install with `conflux enrol`.
  - What a node does follows from where it sits. It is derived, not accepted.
- **The realm credential:**
  - It is one base64 artifact, anchor's **realm manifest** (`formatVersion` 1 and
    `kind: "realm"`, both compared for equality), issued by our team and placed at
    `secrets/guardian_credential`.
  - `setup.sh` validates it, and the API ingests it at boot and seals the root
    seed. It is never uploaded through a route and never returned.
  - A fresh credential for the same realm (renewed or re-issued) is adopted
    without disturbing sub-realms, nodes, or the telemetry secret. A credential
    for a different realm is refused.
- **Two deployment modes, and guardian must work fully in both:**
  - **Online:**
    - Guardian engages with our traveller API (the credential's `renewalUrl`,
      authenticated by its `renewalToken`) to renew its delegation, and for
      whatever related exchanges traveller defines for guardians (e.g. presence,
      release information).
    - Traveller's guardian code is the contract for those calls.
    - Every such call is optional, allowed to fail, and never consulted by
      issuance, sub-realm delegation, node renewal, or revocation.
  - **Offline, inside customer infrastructure:**
    - No egress at all. Our team hands over the credential directly, with a long
      lifetime, and it may carry no renewal pair.
    - Nothing in the stack may need the internet: setup, boot, binaries, TLS
      (`internal`/`own` modes), identity (standalone or an in-infra brokered
      IdP), and telemetry all stay inside the infrastructure.
    - Status reports renewal as offline rather than as an error.
- **Expiry cuts and freezes new issuance:**
  - When guardian's own delegation passes `notAfter` (or the link above is
    severed), existing nodes and sub-realms keep working inside their cut
    subtree: every anchor already issued before the lapse keeps exchanging
    data, revocation continues, and telemetry keeps collecting.
  - Because `anchor` (`realm.CanIssue` and `CheckChain`) refuses new credentials
    and delegations signed beneath an expired delegation, commissioning new
    nodes, minting sub-realms, and renewing credentials beneath the expired link
    are refused until a fresh delegation is adopted.
  - What it also loses is its place in the genesis tree: the link above,
    traveller's bootstrap nodes and relays, and peers outside its own subtree.
    Once a fresh credential arrives (through online renewal or offline
    re-issue), guardian rejoins and resumes issuing without re-commissioning
    existing nodes.
  - Because `anchor` is the leading project, guardian adopts `anchor`'s expiry
    behaviour directly with no backward compatibility: fresh adoption requires a
    live (un-expired) realm credential, and once a delegation passes `notAfter`,
    new issuance and renewal beneath the lapsed link are refused until a fresh
    delegation is adopted.
- **Who renews what:**
  - Guardian renews its own genesis node credentials, every sub-realm
    delegation, and every sub-realm node credential.
  - Nodes call only this guardian.
  - A node credential is clamped to its **sub-realm's** delegation, never to
    guardian's delegation from above.
  - Revocation is refusing to renew. Guardian never issues `CapAdmin` or a
    stop-order capability, and no fleet node credential carries `TELEMETRY`,
    `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, or `ALL`. Nodes commissioned
    with `defense: true` (whether networking nodes with defence enabled or
    dedicated defence nodes) carry `CAPABILITY_DEFENSE`, adapting to anchor's
    intentional design (where `CAPABILITY_DEFENSE` covers `host-defense`
    telemetry and the 5 active-defense RPC pairs (10 RPCs: Publish/Delete for canary, tarpit, mirage, freeze-egress, and redirect), while DNS canary writes require
    both `CAPABILITY_POLICY` and `CAPABILITY_DEFENSE`). A block covers the
    window until a revoked node's credential lapses.
  - **Realm control:** sub-realms are delegated every power. Each realm's admin
    node (once the observer) is made with the realm, starts with the API and
    holds telemetry standing; block, taint and subnets are given to it for ten
    minutes around one operator's action (`AdminNodeService.withPower`) and the
    standing credential is put back. Admin blocks and moves taints, manager
    changes subnets, every action is in `control_events`.
    `GUARDIAN_CONSOLE_CONTROL=off` gives no admin node a power that acts;
    instead operators act from conflux: `POST realms/:id/control-credentials`
    (refused while the console acts) mints an anchor and answers, once, with a
    fixed-term conflux manifest of up to a day — no renewal fields, relay off,
    in a `guardian-cli-<hex>` compartment, its seed stored nowhere — and
    `93-cli-control` proves it with `conflux enrol`, `up` and `block` on an
    operator's machine.
  - The node window is guardian's own choice (ninety days).
- **Telemetry:** one telemetry secret per tree, generated once at ingestion and
  never again. Each node gets its own collector credential, distinct from its
  renewal bearer. Prometheus uses anchor's own `anchor_*` metric names.
- **Components:**
  - **Keycloak & RBAC:** strict FIPS, BCFKS, x509 CAC/PIV, brokered or standalone.
    Authorisation is driven by one authoritative **RBAC resource catalogue**
    (`api/src/auth/permissions.ts`) defining each protected resource (`realms`,
    `nodes`, `node-control`, `realm-members`, `flow-records`, `findings`,
    `telemetry`, `inventory`,
    `endpoints`, `accounts`, `service-accounts`, `pki-authorities`,
    `pki-certificates`, `audit-logs`, `compliance`, `audit-workspaces`, `stack`)
    with explicit `read` and (where applicable) `write` privileges (`write`
    implies `read`). Four human roles in a two-branch hierarchy under
    `guardian-admin` (`admin ⊃ manager ⊃ user` and `admin ⊃ auditor`; `manager`
    is scoped to `all` realms or `specific` active allocated sub-realms in
    `account_realm_scopes` + `realm_members`, and is an admin of the realms it
    operates but for the realms themselves: it runs the users owning a node
    there (making one only with a node), the service accounts within its
    realms and privileges, and the authorities, certificates and TLS endpoints
    it made, reads Activity in that reach and the Audit product whole, and is
    never told the delegation above (`GET /guardian`'s summary); `auditor` is standalone read-only
    across the catalogue except `stack`; `user` is strictly scoped to owned
    nodes with read + enrolment manifest download, and reads the flow records
    those nodes made and the findings about them alone (`nodeOwnerOf`); its
    `findings:write` is its agent's, never a person's change; `user` holds no
    `inventory`, and `inventory:write`, an agent's published
    plan and narrative, is an admin's or a service account's alone) resolve
    deterministically through `ROLE_PERMISSIONS`, plus two out-of-ladder roles:
    `guardian-external-auditor` (invited audit workspaces) and
    `guardian-service-account` (confidential OIDC `client_credentials` service
    accounts `guardian-sa-*` holding `<resource>:read` / `<resource>:write`
    privileges from the grantable subset of the catalogue and a realm boundary,
    never human-only resources like `service-accounts`, `accounts`,
    `audit-workspaces`, or `stack`, provisioned by the prefix-fenced internal
    `guardian-service-accounts` client). Keycloak owns every credential. The API
    never stores or logs a password; in standalone mode the console's People page
    (Manage) or sub-realm Managers panel may set a temporary one in Keycloak,
    generated server-side, answered once to the admin who asked, and changed at
    the first sign-in alongside TOTP.
  - **Postgres:** stock upstream with pgaudit and pgcrypto, TLS enforced,
    least-privilege roles.
  - **API:** NestJS 12, an OIDC resource server with `JwtAuthGuard`, `RolesGuard`,
    and `RealmAccessService`. It supervises `anchord` as a child over gRPC on a
    `0600` socket. That `anchord` signs only: no listener, no membership, no
    peers. One more `anchord` per realm, Credentials off, hosts the realm's admin
    node: it orders each member's report in-band and acts on members for operators.
    **Explicit owner-approved extension — Data S3 management bridge:** operators
    may optionally store per-node S3 SigV4 credentials sealed by `SealService`
    (`nodes.data_s3_access_key_id` + `nodes.data_s3_secret_sealed`; the secret is
    never returned in plaintext or logged, and both columns are clearable at any
    time). To browse buckets and stream objects on a data node's overlay-only S3
    gateway without exposing an HTTP listener outside the overlay, the API opens
    on-demand, short-lived userspace `anchord` bridges (`-allow-credentials=false`,
    `-allow-observability=false`, outbound-only, zero control powers, bound to
    the target node's compartments, socket under `/tmp/gs3-<short>/S.anchord`)
    and forwards loopback HTTP over `Node.StartForward`, signing upstream calls
    with FIPS HMAC-SHA256 SigV4 and zeroing secret buffers on idle expiry, close,
    or shutdown.
  - **App:** a Next.js backend-for-frontend with httpOnly cookies.
  - **MCP:** an always-on NestJS 12 Streamable HTTP MCP server (`mcp/`) on
    `guardian-edge` only (zero access to `guardian-internal`, Postgres, seal keys,
    or `anchord`), routed by Caddy at `/mcp` (and the OAuth metadata and `/oauth/token`) for scoped service accounts.
  - **Findings:** an AI agent linked over MCP reports what it concluded from the
    flow store as findings, each resting on cited records or saved queries;
    people decide what happens to them. Nothing in a finding acts on a node: a
    suggested block is a button for a person whose role allows it, and an agent
    blocks only by calling `block_node` itself with `node-control:write`.
    Each admin, manager or user may link one agent, a service account of their
    own that never holds more than they do (a manager's: their realms, no plan,
    no blocking; a user's: realm boundary `owned-nodes`, their own nodes alone,
    hunting only, and findings only about those nodes), and comes down with
    them when an admin changes their role, realms or account; with every task
    off it is disabled. Its runs and schedule are its own, findings are shared
    per realm.
    Claude and ChatGPT link it by OAuth (code + PKCE, the agent's own client id
    and secret): the owner alone approves, and the token is the agent's own
    Keycloak token, so guardian's roles decide what it does.
  - **Collector:** OpenTelemetry. Both direct Caddy ingress (`GUARDIAN_INGRESS=direct`,
    with optional `GUARDIAN_TLS_CA` PEM support under `GUARDIAN_TLS=own`) and
    Cloudflare Tunnel (`GUARDIAN_INGRESS=cloudflare`, with Zone gRPC and HTTP/2
    origin enabled on `caddy:8444`) carry OTLP/gRPC at `GUARDIAN_HOST:443`.
  - **Caddy:** on 443, the only published port (plus unpublished `:8444` for `cloudflared`).
- **Crypto:** PBKDF2, not argon2. FIPS 140-3 (OpenSSL 3.1.2 provider) for the
  Node layer, when opted in. Containers don't inherit host crypto. `anchord`'s
  ML-DSA signing is outside the validated module, and that is documented.
- **FIPS Node is optional.** The default base is stock Node and must build on any
  host. The FIPS base (`build-node-fips.sh`, 30–60 minutes) is opt-in via
  `NODE_BASE`. Keycloak is strict FIPS regardless.
- **Binaries:**
  - The API runs the pinned `anchord` and lockdown `anchorctl` (`linux-amd64`)
    out of conflux, which carries them: the newest conflux release of its
    channel (`latest` by default, or `dev-latest` when the owner names it; both
    pin to the single production genesis), checked and staged when
    the image is built, and replaced by a newer release of the same channel by
    the hourly updater once its `anchord` has proven it signs beneath this
    realm (off with `GUARDIAN_CONFLUX_UPDATES=off`). An air-gapped install hands
    one over (`setup.sh --conflux`), which is never replaced.
  - Nodes get conflux from the console (`GET /conflux/:name`), every platform
    of the release the API runs.
  - Nothing binary is committed. `anchoradmin` never enters guardian. Automated
    suites fetch `anchor`'s prebuilt pair (`latest` or `dev-latest`) from public
    `veil-net/anchor-public-releases` (zero access to `veil-net/anchor` source code,
    no App secret required),
    wrap it into `conflux`, and run under an offline delegated test credential
    (`GUARDIAN_DEV_TEST_CREDENTIAL`, pinned to the single production genesis),
    leaving `ci/tree/` for schema
    and contract fixture tests.
- **`secrets/` is the deployment.** `setup.sh` never overwrites anything in it
  without `--force`.
- **Relationships:**
  - **anchor** is the source of truth for the proto contract, manifest formats,
    realm policy and chain/cut semantics, and release names.
  - **traveller** is the source of truth for the guardian-facing API (renewal and
    related routes) and for the renewal pair in the credential, and the
    reference for patterns guardian mirrors (anchor supervision and client, proto
    sync/lock, setup and FIPS scripts, the CI anchor action). Traveller's own
    console UX for guardians is traveller's concern, not guardian's.
  - **conflux** shares the `guardian-node` contract
    (`docs/contracts/guardian-node.md`). Neither repository owns it alone.

## Threat model

- Anchor nodes run genuine, unmodified anchor and conflux. Don't raise overlay
  findings that only hold against a modified peer. The overlay protocol and
  credential chain are anchor's threat model.
- Our team, which issues realm credentials, and the traveller API at the
  credential's `renewalUrl` are trusted. The connection to traveller is in
  scope: TLS verification, the bearer token at rest and in transit, response
  validation, bounded response sizes, timeouts, and no redirects to other hosts.
- Also in scope:
  - operators and their roles (separation of duties across the four roles,
    break-glass, the bootstrap admin)
  - anyone who can reach Caddy: the console, the API, the node renewal route
    with its bearer, and the OTLP endpoint
  - the `anchord` socket and child process
  - secrets at rest (`secrets/`, sealed columns, keystores) and in transit (TLS
    everywhere internally)
  - the supply chain (image pins, licences, the binary digests)
  - logs and audit integrity
- The realm credential's private half is the most sensitive value in the system.

## Design references

- anchor is the reference for overlay behaviour, formats, and cut semantics.
  traveller is the reference for the guardian-facing API and the patterns
  guardian mirrors. The DoD, ISM, and NCSC baselines and FIPS 140-3 are the
  reference for compliance controls.
- Don't "correct" deliberate deviations: no MongoDB, PBKDF2,
  commissioned-never-enrolled, no clamp to the delegation from above, no stop
  orders, and continuing to work after expiry. Flag unclear ones.
- Where guardian's docs describe anchor or traveller behaviour differently from
  their current code, fix guardian's docs. Where a sibling's docs and code
  disagree, flag it rather than guessing.
