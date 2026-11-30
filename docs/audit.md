# Audit

Guardian is a tool for the people who answer an audit, not a service that
answers it for them. It keeps records, tests itself against them, and hands
an auditor the evidence -- framework by framework, for the period asked about
-- and says plainly what it does not do. Everything in this area is read by
`guardian-auditor` and up.

| Where | What |
|---|---|
| [Records](architecture.md#records-any-period-a-page-at-a-time) | every log over any period, a page at a time or whole as CSV |
| [Keycloak's own records](identity.md#keycloaks-own-records) | sign-ins and identity-provider changes, kept past Keycloak's expiry |
| [The control catalogue](#the-control-catalogue) | what guardian evidences, for which requirement of which framework |
| [Evidence](#evidence) and [packs](#evidence-packs) | each item on its own, or every item a framework calls on in one signed zip |
| [Access reviews](#access-reviews) | a periodic review of everyone's access, recorded row by row |
| [Tests](#tests) | guardian's checks on its own records, and each requirement's status from them |
| [The auditor workspace](#the-auditor-workspace) | an audit an outside auditor works in: its period, its members, their requests |
| [Known gaps](compliance.md) | what guardian does not do, each against the requirement it falls short of |

## The control catalogue

`GET /audit/catalogue` answers, for each framework guardian maps:

- **the requirements guardian holds evidence for**, each with the evidence items
  and tests that bear on it, the known gaps against it, and whether guardian's
  part covers it (`evidence`) or only part of it (`partial`, with a note saying
  what the deployer adds);
- **the framework's other requirements, by identifier** (`outside`): governance,
  people, premises, suppliers -- the deployer's own evidence. A page says how many
  there are, never that they are met.

| Framework | Edition | Held at |
|---|---|---|
| SOC 2 | Trust Services Criteria 2017, points of focus revised 2022 | criterion (`CC6.1`) |
| ISO/IEC 27001 | 2022, Annex A | control (`5.18`) |
| APRA CPS 234 | effective 1 July 2019 | section (`controls`, `testing`) |
| APRA CPS 230 | effective 1 July 2025 | section (`operational-risk`, `continuity`) |
| ASD ISM | guidelines as of 2026 | guideline topic (`authentication`, `cryptography`) |
| NIST SP 800-53 | Revision 5 | control (`AC-2(4)`) |

APRA's standards are cited by section, and the ISM by guideline topic: the
ISM's control numbers move every quarter, and a section is what an APRA-regulated
entity's own mapping uses. NIST SP 800-53 is the mapping
[compliance.md](compliance.md) already keeps.

**In guardian's own words.** Every title says what a requirement asks in a line
of guardian's. No framework's text is reproduced: identifiers are facts, and
what a requirement says is its owner's, read in the framework itself.

**The known gaps are the same register.** `api/src/audit/catalogue/gaps.ts`
holds each of [compliance.md](compliance.md)'s known gaps by number, name and
status, against the requirements it falls short of; a spec fails when the two
differ, and when a requirement lists a gap the gap is not against.

**Guardian's mapping, for you to adopt.** The catalogue says which of
guardian's records bear on which requirement. It certifies nothing: whether a
requirement is met is the auditor's finding, and what a framework requires of
your organisation is your compliance owner's call. Review the mapping against
your own scope before relying on it, and keep your own where it differs.

**Changing it.** The catalogue is data in `api/src/audit/catalogue/`, versioned
with guardian (`version`, which a pack records), and changed like any code. Its
spec checks what can be checked: every evidence item, test and gap it names
exists, each is used, each requirement is listed once, and ISO's 93 controls and
SOC 2's 33 common criteria are all accounted for. What a framework requires is a
judgement no spec makes, which is why each deployment reviews the mapping for its
own audit.

## Evidence

`GET /audit/evidence` lists the items the catalogue names; `GET
/audit/evidence/:item?from&to&realms` downloads one, a CSV or a document, or a
zip where an item has a file per realm (the CBOM). Each download is recorded
(`evidence_downloads`): who, when, which item, for what period. So is each readiness
report Discover reads (`readiness-report`, its window as the period, its realm or none
for every realm), whose ID is that row's ([observability](observability.md)): the one
writer of the table is `recordDownload`.

Each item says how far it reaches:

| `asOf` | Meaning | Items |
|---|---|---|
| `period` | every record in the period asked for | access changes, credential renewals, revocations, network control changes, key management record, sign-ins, identity provider changes, and the access review: the latest closed in the period |
| `build` | as at the moment it is made | people and roles, privileged accounts, node inventory, blocks in force, certificate inventory, monitoring coverage, platform configuration, known gaps |
| `inventory-window` | what the observers reported over the last 90 days | the CBOM |
| `latest-probe` | each endpoint's latest probe | encryption-in-transit tests |

People and roles come from Keycloak, blocks from each realm's admin node (a realm
whose admin node does not answer is named, and its blocks left out), and the
platform configuration is what setup declared, not what was observed from
outside. The encryption-in-transit tests (`tls-probes.csv`) give each endpoint's
negotiated protocol, key exchange and signature, the serial of a certificate
from here it served, and, whoever issued it, the served certificate's issuer and
validity (`leaf_issuer`, `leaf_not_before`, `leaf_not_after`, last): empty for an
endpoint that was not reached, or whose latest probe came from a conflux before
1.1.0. Each log file is one consistent read; a pack's files are made one after
another, each stamped with how far it reaches.

## Evidence packs

`GET /audit/packs/new?from&to&frameworks&realms` builds a pack as it downloads:
every item the chosen frameworks call on (all six when none are named), the
known gaps always, and the catalogue for those frameworks.

| In the zip | What |
|---|---|
| `evidence/…` | the items' files |
| `catalogue.json` | the requirements, evidence, tests and gaps, for those frameworks |
| `manifest.json` | every file's SHA-256 and size, how far each item reaches and where it came from, what could not be made and why, the keys that signed it |
| `manifest.json.es384.sig` | ECDSA P-384 over SHA-384 of the manifest's exact bytes, DER |
| `manifest.json.mldsa87.sig` | ML-DSA-87 over the same bytes, where the runtime has it |
| `keys/<id>.pem` | each public key, its id the SHA-256 of its SPKI |
| `SHA256SUMS`, `VERIFY.txt` | the manifest's hashes for `sha256sum -c`, and how to check all of it |

To check a pack: compare each key's fingerprint with the one guardian lists to
your own account (`GET /audit/signing-keys`, or for an audit's own auditors
`GET /audit/audits/:id/signing-keys`), never only the copy in the pack;
then `openssl dgst -sha384 -verify keys/<id>.pem -signature
manifest.json.es384.sig manifest.json` (and, with OpenSSL 3.5 or later,
`openssl pkeyutl -verify -pubin -inkey keys/<id>.pem -rawin -in manifest.json
-sigfile manifest.json.mldsa87.sig`); then `sha256sum -c SHA256SUMS`.

Every pack is recorded (`GET /audit/packs`): who built it, when, for what, and the
manifest exactly as signed with its signatures (`GET /audit/packs/:id/manifest.json`),
so a pack an auditor holds can be matched to the record. It is written `building`
before the first byte and settled `complete`, or `aborted` when an item fails
part way, which also ends the download without its last bytes. A download
cancelled part way ends the build where it stands, and the read it was
streaming with it, and the pack is recorded `aborted`; one an API stopped part
way through is recorded `aborted` when it starts again. The keys a manifest
names are the ones that signed it, read once for the pack. A period's record
with no realm named covers every realm, archived ones included; what is as at
the build (nodes, blocks, the CBOM, coverage) is the active realms'.

**The keys** are made at first boot, their private halves sealed. `POST
/audit/signing-keys/rotate` (admin) retires the keys in use and makes new ones;
a retired key stays listed, so last year's pack still checks -- until a schema
change starts the database over and every key with it: keep the keys
(`GET /audit/signing-keys`) with the packs they signed before an upgrade does
([deployment](deployment.md#upgrades)). What the signature does and does not
show, and who could sign, is [gap 20](compliance.md).

**Packs hold personal information** -- people, roles, the addresses they signed in
from. They are made for an auditor; keep them as you keep the rest of your audit
evidence.

## Access reviews

An admin starts a review (`POST /audit/reviews`): every account as it stands
now, with what bears on keeping it -- its role and state, the setup Keycloak
still asks of it, the nodes it commissioned, the certificates it issued and
the changes made to it in the review's period, and its last sign-in. Each row
is then decided -- keep, change or remove -- with a note, and the review closed.
Reading them (`GET /audit/reviews`, `/:id`, `/:id/review.csv`) is auditor and up.

- **Nobody decides their own row.**
- **An admin's row is for an admin other than the one who started the
  review,** always; and closing is for an admin other than the starter, or the
  starter when no other enabled admin exists -- the admins there are when it
  closes, not as the review found them.
- **Every row someone may decide is decided before it closes.** A row nobody
  may decide stays undecided, and the review closes with
  `noIndependentReviewer` set: with one admin, the starter's own row; with two,
  the other admin's, which only the starter is left to decide. The gap is in
  the evidence, named, rather than the review never ending. A closed review's
  rows do not change: a decision holds the review open until it commits, so a
  close that lands while one is written waits for it.
- **A decision changes nothing.** Removing someone, or changing their role, is
  done in People and recorded there; the review records the decision.

The latest review closed in a period is the `access-review` evidence item, and
goes into every pack whose frameworks call on it.

## Tests

Guardian tests its own records against statements that should hold -- no
connection on a NULL cipher or TLS older than 1.2, no computer on an expired
credential, nobody changing their own access, every certificate authority
signing with ML-DSA -- each tied in the catalogue to
the requirements it bears on. They run hourly, and when a manager asks
(`POST /audit/tests/run`).

- **When they run.** The first run is a minute after the API starts, and then
  one an hour, counted from the start. Each test says when the next of those
  falls (`nextRunAt`) and how far apart they are (`everySeconds`); a run a
  manager asks for moves neither. Kept by the API that runs the timers, so it
  starts again with it.

- **A lapsed phone is not a failing control.** The expired-credential test counts
  machines. A phone (`nodes.kind`) lapses while it is switched off, admits nothing
  while lapsed, and renews at its next start, so it is away and not counted; the node
  inventory says what each node is, and its credential's date, all the same.
- **A status, and what it found.** `failing` is a control not holding;
  `attention` is something a person should look at, including a source that
  could not be read this run (Keycloak, an admin node), which is never taken as
  passing. `GET /audit/tests/:id` lists what it found.
- **Since, exactly.** Only a change of status is stored
  (`audit_test_transitions`), never compacted, so how long a test has been
  failing is exact however often it runs, and its history is every change.
- **Owner and deadline.** An admin names who answers for a test and how many
  days it may stay wrong (`PATCH /audit/tests/:id`); past that it reads overdue.
- **Each requirement's status** in `GET /audit/catalogue` is worked out here
  from its tests' latest run: the worst of them, or `untested` when it has none.
  A requirement passing its tests is not a requirement met -- that is the
  auditor's finding.

## The auditor workspace

An admin opens an audit (`POST /audit/audits`): a name, the frameworks, the
period. Outside auditors join it by an admin admitting their account
(`POST /audit/audits/:id/members`), which must hold `guardian-external-auditor`
([identity](identity.md#roles)).

- **Access needs both** the role and a current membership. An outside auditor
  lists the audits they are in and gets 404 for any other, so cannot learn what
  else exists; removed, they read nothing of it. Everyone at auditor and above
  reads every audit.
- **The list counts each audit** (`GET /audit/audits`): who is admitted now
  (`admitted`, their usernames), how many were removed (`removed`) and its
  requests by status (`requestCounts`), counted by the database across the
  list rather than read audit by audit. An outside auditor's counts are of its
  own audits, and say no more than each one's page shows it.
- **Its period and frameworks, whatever is asked.** An item read through an
  audit (`/audit/audits/:id/evidence/:item`) and a pack built through it
  (`…/packs/new`) are for the audit's period, and an item its frameworks do not
  call on is a 404: a CPS 230 audit's auditors read nothing of who signed in.
  An answer cites only those items too. `GET /audit/audits/:id/evidence` names
  them -- each item's id, name, kind and description, as the catalogue has it --
  which is how an outside auditor, who reads no catalogue, knows them. Its
  auditors check a pack's key at `GET /audit/audits/:id/signing-keys`.
- **Outside, and independent.** An account holding a role of the ladder is not
  admitted as an audit's auditor, and nobody accepts or rejects an answer they
  gave.
- **Requests.** The audit's auditors raise them and accept or reject the
  answers; managers and above answer, pointing at evidence items; both comment.
  An accepted request is settled. Answering, and accepting or rejecting, write
  only the request as it was read: one changed since is refused, to be read
  again.
- **Kept.** Membership only grows -- a removal keeps the row, with who removed
  it and when -- and so do requests and comments: an answer that replaces
  another keeps the one before, and how it was decided, as a comment. A closed
  audit is read, not written: every write holds it open until the write
  commits, so a close that came first refuses the write (409), one that lands
  while it is under way waits for it, and an audit closes once.

