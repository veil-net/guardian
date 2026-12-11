# Audit

Guardian maintains audit logs, runs automated control checks against its own data, and exports signed evidence packs organised by compliance framework and date range. Audit endpoints are readable by `guardian-auditor` and `guardian-admin`.

| Area | Summary |
|---|---|
| [Records](architecture.md#records-any-period-a-page-at-a-time) | Paginated queries and full-snapshot CSV exports across all audit tables |
| [Keycloak's own records](identity.md#keycloaks-own-records) | Sign-in and IdP admin events copied out of Keycloak for extended retention |
| [The control catalogue](#the-control-catalogue) | Mapping of Guardian evidence, tests, and gaps to six compliance frameworks |
| [Evidence](#evidence) and [packs](#evidence-packs) | Individual evidence exports and signed per-framework zip bundles |
| [Access reviews](#access-reviews) | Periodic per-account access reviews with independent-reviewer rules |
| [Tests](#tests) | Scheduled and on-demand checks against live Guardian records |
| [The auditor workspace](#the-auditor-workspace) | Scoped audits for external auditors with evidence requests and comments |
| [Known gaps](compliance.md) | Documented control gaps and design boundaries mapped to framework requirements |

## The control catalogue

`GET /audit/catalogue` returns the control mapping for each supported framework:

- **Mapped requirements:** Each requirement for which Guardian holds data lists its linked evidence items, automated tests, relevant known gaps, and coverage level (`evidence` when Guardian covers its scope, or `partial` with notes on what the operator must supply).
- **Out-of-scope requirements (`outside`):** Organisational controls (governance, HR, physical security, vendor management) are listed by identifier so coverage counts stay accurate; Guardian never marks them met.

| Framework | Edition | Mapped granularity |
|---|---|---|
| SOC 2 | Trust Services Criteria 2017 (points of focus revised 2022) | Criterion (`CC6.1`) |
| ISO/IEC 27001 | 2022, Annex A | Control (`5.18`) |
| APRA CPS 234 | Effective 1 July 2019 | Section (`controls`, `testing`) |
| APRA CPS 230 | Effective 1 July 2025 | Section (`operational-risk`, `continuity`) |
| ASD ISM | 2026 guidelines | Guideline topic (`authentication`, `cryptography`) |
| NIST SP 800-53 | Revision 5 | Control (`AC-2(4)`) |

APRA standards are mapped by section and ASD ISM by guideline topic because ISM control IDs change quarterly while APRA compliance teams map by section. NIST SP 800-53 aligns directly with [compliance.md](compliance.md).

- **Original wording:** Requirement titles are concise summaries rather than verbatim text from copyrighted standards.
- **Single gap register:** `api/src/audit/catalogue/gaps.ts` mirrors every gap number, title, and status in [compliance.md](compliance.md). Unit tests fail if the two diverge or if a requirement references an unrelated gap.
- **Advisory mapping:** The catalogue shows which Guardian records relate to each requirement; it does not certify compliance. Compliance owners and auditors should review the mapping against their own scope.
- **Maintenance:** Catalogue data lives in `api/src/audit/catalogue/` and carries a version recorded in every evidence pack. Unit tests verify referential integrity across all evidence items, tests, gaps, ISO's 93 Annex A controls, and SOC 2's 33 Common Criteria.

## Evidence

`GET /audit/evidence` lists all catalogue evidence items. `GET /audit/evidence/:item?from&to&realms` downloads an item as CSV, JSON/text, or a zip (when split per realm, such as the CBOM). Every download is recorded in `evidence_downloads` (actor, timestamp, item, date range), along with each Discover readiness report (`readiness-report`, linked by report ID; see [observability.md](observability.md)).

Each evidence item declares its time scope (`asOf`):

| `asOf` | Meaning | Items |
|---|---|---|
| `period` | All records within the requested `[from, to]` window | Access changes, credential renewals, revocations, network control changes, PKI events, sign-ins, IdP admin changes, and the latest access review closed in the period |
| `build` | Point-in-time snapshot when generated | People and roles, privileged accounts, node inventory, active blocks, certificate inventory, monitoring coverage, platform configuration, known gaps |
| `inventory-window` | Observer telemetry reported over the past 90 days | CycloneDX CBOM |
| `latest-probe` | Most recent probe result per watched endpoint | Encryption-in-transit tests (`tls-probes.csv`) |

User/role snapshots come from Keycloak, active blocks come from each realm's admin node (unreachable realms are named and omitted), and platform configuration reflects what `setup.sh` configured. `tls-probes.csv` records negotiated protocol, key exchange, signature algorithm, matched Guardian certificate serial (when issued locally), and served certificate metadata (`leaf_issuer`, `leaf_not_before`, `leaf_not_after`, empty if unreachable). Individual log exports use a single consistent database snapshot; items within a pack are generated sequentially and each records its own scope timestamp.

## Evidence packs

`GET /audit/packs/new?from&to&frameworks&realms` streams a signed zip archive containing every evidence item referenced by the requested frameworks (all six by default), the known gaps list, and the filtered catalogue:

| File in zip | Contents |
|---|---|
| `evidence/…` | Generated evidence files |
| `catalogue.json` | Requirements, evidence links, tests, and gaps for the selected frameworks |
| `manifest.json` | SHA-256 and byte size for every file, scope timestamps, generation errors (if any), and signing key IDs |
| `manifest.json.es384.sig` | DER-encoded ECDSA P-384 (SHA-384) signature over `manifest.json` |
| `manifest.json.mldsa87.sig` | ML-DSA-87 signature over `manifest.json` (present on stock Node builds) |
| `keys/<id>.pem` | Signing public keys (ID is SHA-256 of SPKI) |
| `SHA256SUMS`, `VERIFY.txt` | Checksums for `sha256sum -c` and verification instructions |

### Verifying a pack

1. Confirm each key fingerprint in `keys/<id>.pem` against the authenticated API (`GET /audit/signing-keys`, or `GET /audit/audits/:id/signing-keys` for external auditors) rather than trusting the copy bundled in the zip alone.
2. Verify the manifest signature:

   ```bash
   openssl dgst -sha384 -verify keys/<id>.pem -signature manifest.json.es384.sig manifest.json
   # With OpenSSL 3.5+ when manifest.json.mldsa87.sig is present:
   openssl pkeyutl -verify -pubin -inkey keys/<id>.pem -rawin -in manifest.json -sigfile manifest.json.mldsa87.sig
   ```

3. Verify file checksums:

   ```bash
   sha256sum -c SHA256SUMS
   ```

Every pack build is logged (`GET /audit/packs`) along with its exact signed manifest (`GET /audit/packs/:id/manifest.json`). Builds start in `building` status and settle as `complete` or `aborted` (on generation error, client disconnect, or API restart mid-stream). Omitting `realms` includes archived realms for period-scoped logs and active realms for point-in-time snapshots.

**Signing keys:** Generated on first boot with private keys sealed in PostgreSQL. Admins can rotate keys via `POST /audit/signing-keys/rotate`; retired public keys remain listed so historical packs continue to verify. Signing keys persist across normal schema upgrades, though archiving the public key list (`GET /audit/signing-keys`) alongside exported packs is good practice before any manual database rebuild. See [gap 20](compliance.md#20-evidence-packs-are-signed-by-keys-guardian-itself-holds) for key-custody limits.

**Sensitive data:** Packs contain usernames, roles, and login IP addresses. Store and transmit them according to your audit-evidence handling policy.

## Access reviews

Admins open a review with `POST /audit/reviews`. Guardian snapshots every account along with its role, status, pending Keycloak required actions, commissioned nodes, issued certificates, recent account changes, and last sign-in. Reviewers record a decision (`keep`, `change`, or `remove`) and note for each row, then close the review. `guardian-auditor` and `guardian-admin` can read reviews and export CSV (`GET /audit/reviews`, `/:id`, `/:id/review.csv`).

Separation-of-duties rules:

- **No self-review:** Nobody can decide their own account row.
- **Independent admin review:** Admin rows and closing must be completed by an admin other than the one who started the review. If no other enabled admin exists at close time, the starter may close it.
- **Explicit gap recording:** Every decidable row must have a decision before closing. Rows that no eligible reviewer can decide (for example, the sole admin's own row, or the second admin's row in a two-admin deployment) stay undecided and set `noIndependentReviewer` on the closed review so the gap is visible in the evidence. Closing waits for in-flight row decisions and locks the review once committed.
- **Record only:** Review decisions do not modify Keycloak accounts; operators apply changes on the **People** page (which generates its own `account_events` entries).

The most recent review closed within a requested period is included as the `access-review` evidence item.

## Tests

Guardian runs automated checks against its own state — for example, verifying no connections use NULL ciphers or TLS < 1.2, no active nodes hold expired credentials, no operator modified their own access, and all managed CAs sign with ML-DSA. Each test links to the relevant requirements in the control catalogue. Tests run automatically one minute after API startup, hourly thereafter, and on demand via `POST /audit/tests/run` (admin only).

- **Schedule reporting:** Each test exposes `nextRunAt` and `everySeconds`; manual runs do not shift the hourly schedule.
- **Statuses:** `passing` means the check held; `failing` means a control violation was found; `attention` flags items needing inspection, including unreachable upstream sources (Keycloak or an admin node), which never silently pass. `GET /audit/tests/:id` returns detailed findings.
- **Exact transition history:** Only status changes are appended to `audit_test_transitions` without compaction, preserving exact failure start times and full history.
- **Ownership and SLA:** Admins can assign an owner and remediation window in days (`PATCH /audit/tests/:id`); tests failing past their window appear as overdue.
- **Catalogue roll-up:** Each requirement's status in `GET /audit/catalogue` reflects the worst status among its linked tests (or `untested` if none exist). Passing automated checks informs an audit but does not constitute compliance sign-off.

## The auditor workspace

Admins create scoped audits via `POST /audit/audits` with a name, framework list, and date range, then admit external auditors via `POST /audit/audits/:id/members`. External auditor accounts must hold `guardian-external-auditor` ([identity.md](identity.md#roles)).

- **Scoped access:** External auditors need both the `guardian-external-auditor` role and active membership in the audit. They see only audits they belong to and receive `404` for all others; once removed, access ends immediately. Internal `guardian-auditor` and `guardian-admin` accounts can view all audits.
- **Summary counts:** `GET /audit/audits` returns current members (`admitted`), count of removed members (`removed`), and request status totals (`requestCounts`), filtered to the caller's visible audits.
- **Enforced boundaries:** Evidence downloads (`/audit/audits/:id/evidence/:item`) and packs (`…/packs/new`) are locked to the audit's configured date range and frameworks. Requesting an evidence item outside those frameworks returns `404` (for example, a CPS 230 audit cannot pull sign-in logs). `GET /audit/audits/:id/evidence` lists the permitted items, and `GET /audit/audits/:id/signing-keys` exposes the pack verification keys.
- **Role separation:** Accounts holding any internal Guardian role cannot be added as external auditors, and nobody can accept or reject their own request answer.
- **Evidence requests:** External auditors open requests and accept or reject responses; admins answer with references to permitted evidence items; both sides can comment. Optimistic concurrency rejects stale updates when a request has changed since it was read, and accepted requests are locked.
- **Audit trail and closing:** Membership records, requests, and comments are append-only (removals stamp who/when rather than deleting; revised answers archive the previous answer and decision as a comment). Closed audits are read-only; concurrent writes are serialised against closing so a close waits for in-flight writes and subsequent writes return `409`.
