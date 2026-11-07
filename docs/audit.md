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
