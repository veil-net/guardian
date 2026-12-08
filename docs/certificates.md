# Certificates

Guardian keeps certificate authorities, issues post-quantum X.509 certificates from them,
publishes their revocation lists, and probes the TLS endpoints that serve them. Every key,
signature and check is made by **`conflux cert`**, the certificate toolkit in the conflux this
deployment already runs: ML-DSA from the root to the leaf unless an operator asks for
otherwise, in FIPS 140-3 mode (conflux's `docs/cert.md` is the toolkit's reference). The API
does no X.509 of its own; the console's **Certificates** page is where operators work.

## What it does

| | |
|---|---|
| **Authorities** | A root, and by default an issuing CA beneath it (`NAME Root CA`, ML-DSA-87, 10 years; `NAME Issuing CA`, ML-DSA-65, 5 years), made by `conflux cert ca init`. With one tier the root issues. An authority never issues another CA. |
| **Issuing** | For a certificate signing request, whose key stays where it was made (recommended), or for a key made here and handed over **once**, in a PKCS#12 file under a passphrase the operator gives. The request is read first (`conflux cert show`): its signature must verify. What the operator changes of its name and alternative names is what is certified. Used by servers, clients or both (`--profile`). A certificate cannot outlive its issuer. |
| **Renewing** | A new certificate for the same subject, names and use, from the same authority: for the same key when the key stayed where it was made, or a new key handed over once when guardian made the old one. The old one stays valid until it lapses or is revoked. |
| **Revoking** | Final, with a reason (superseded, key compromise, affiliation changed, cessation of operation, unspecified). The authority's list is published again at once. |
| **Lists** | Each authority's CRL (and with two tiers its root's), published again **daily**, and two hours before its `nextUpdate` when that comes sooner, each valid for the authority's `crlDays` (7 by default), and by hand. |
| **Endpoints** | Any TLS server, probed with `conflux cert probe` every **six hours** and when asked: a handshake from this guardian, nothing sent after it. It **holds** when the key exchange is ML-KEM, alone or in a hybrid (X25519MLKEM768, SecP256r1MLKEM768, SecP384r1MLKEM1024, ML-KEM-1024), and fails on a classical one. A server certificate's name is watched on 443 as soon as it is issued. A chain that verifies to an authority here names the certificate it serves, by its serial; any other is not issued here, and from conflux 1.1.0 is named by its issuer and dated from the probe, which describes the certificate the server sent whether or not its chain verifies (the report's `leafIssuer`, `leafNotBefore`, `leafNotAfter`), so its time left reads as an issued one's does. |

## Who may do what

| | user | auditor | manager (all) | admin |
|---|---|---|---|---|
| Read certificates, authorities, endpoints, the files | | ✓ | ✓ | ✓ |
| Read the PKI event record (`GET /pki/events`, `.csv`) | | ✓ | | ✓ |
| Read a signing request, issue, renew | | | ✓ | ✓ |
| Watch, probe and stop watching an endpoint | | | ✓ | ✓ |
| Revoke a certificate | | | | ✓ |
| Make an authority, change its purpose and lifetimes, publish its lists | | | | ✓ |

A certificate expires on its own, so issuing is a manager's, beside commissioning a node;
revoking one is final, and an authority signs for everything beneath it, so both are an
admin's.

## Where everything is kept

**In guardian's database, and nowhere else.** conflux keeps a managed CA in a directory;
guardian keeps that directory's files in `cert_authorities` instead, column by column, and lays
them out in a private directory on the API's `/tmp` — a tmpfs, 0700 — for the length of one
`conflux cert ca` command, reading back what changed in the same transaction. The authority's
row is locked `FOR UPDATE` for the length of it, as conflux's own `.lock` holds its directory.
So a backup of the database is a backup of every authority (`docs/deployment.md`, Backup), and
nothing about one outlives a command on any disk.

- **The CA keys are sealed twice over.** conflux writes each CA key PBES2-encrypted
  (PBKDF2-HMAC-SHA-256, 600,000 iterations, AES-256-CBC) under a passphrase of 32 random
  bytes; that passphrase is sealed with the deployment's seal key, as a realm's root seed is.
  The database alone opens neither. A passphrase reaches only the conflux process that needs
  it, in its environment (`--passphrase-env`), never in its arguments.
- **No subscriber's key.** `certificates` holds each certificate, the request it was issued
  for (public), its fingerprints and who issued it. A key made here exists in the API's tmpfs
  for the length of the request that made it, goes back once in the PKCS#12 file, and is in no
  row and no log. The console holds the file only while its dialog is open.
- **The record** is `pki_events`: every authority made or changed, list published,
  certificate issued, renewed or revoked, endpoint watched or dropped, with who, from where and
  how it went — a refusal by conflux in its own words — and what the probes found each time an
  endpoint's outcome or the certificate it serves changed.

The schema is in `api/src/database/schema.ts`.

## The distribution point

Every certificate an authority issues names where its issuer's list is: its CRL distribution
point, `https://<GUARDIAN_API_URL host>/ca/<slug>/ca.crl`. caddy forwards exactly four reads
under `/ca/` to the API, with no session (`caddy/Caddyfile`, `@ca`):

| | |
|---|---|
| `GET /ca/<slug>/ca.crl` | the issuing CA's list (the root's, with one tier): one DER CRL, `application/pkix-crl`, as RFC 5280 asks over HTTP |
| `GET /ca/<slug>/root.crl` | with two tiers, the root's list, of the issuing CA |
| `GET /ca/<slug>/chain.pem` | the issuing CA and the root, PEM |
| `GET /ca/<slug>/root.pem` | the root, PEM: what relying parties trust |

They are answered from the database and sign nothing, and are throttled at 60 a minute per
address. The address is fixed into every certificate when it is issued, so **changing
`GUARDIAN_API_URL` leaves earlier certificates naming the old one**: re-issue them, or keep the
old name reaching this stack.

## Online, offline and expired

Nothing here needs the internet, traveller, or an unexpired delegation: authorities, issuing,
renewing, revoking and the lists work on a stack with no egress, and the realm credential's
state does not touch them. A probe reaches whatever the API's networks reach (the stack's own
and the edge's), and an endpoint it cannot reach is *unreachable*, not failing.

## Which conflux

`conflux cert` came in conflux **1.1.0**. A guardian built from a channel whose release is
older (conflux's `latest` is 1.0.0 until 1.1.0 is released) runs no toolkit: the page says so,
nothing can be issued, revoked or probed, and the daily lists and probes wait until it can. A
conflux not running in FIPS 140-3 mode (OpenBSD's) is refused the same way (conflux exit 70).
`GET /pki/toolkit` says which. A probe dates the certificate an endpoint sends from 1.1.0's release
on (conflux `dev` since veil-net/conflux#34). A report kept from an older conflux, a `dev` build
before that included, dates nothing: the console says only that a certificate from elsewhere was
issued externally, until a probe by a newer conflux dates it.

## What it does not do

As conflux: no OCSP, ACME, Certificate Transparency, SLH-DSA, composite certificates, or
probing of STARTTLS or QUIC; PKCS#12 only in the profile FIPS 140-3 approves (PBES2 bags, a
PBMAC1 MAC), which OpenSSL 3.4 and later read. Most browsers and TLS stacks built on older
OpenSSL cannot use an ML-DSA certificate yet: for a server those clients must reach, issue an
ECDSA leaf (from an ML-DSA authority, if you like), which is classical but widely accepted.

## Routes

All under `/pki`, through the console's BFF (`app/app/api/guardian/[...path]`):

| Route | Role |
|---|---|
| `GET /pki/toolkit` | auditor / manager (all) / admin |
| `GET /pki/authorities`, `GET /pki/authorities/:id`, `GET /pki/authorities/:id/files/{chain,root,crl,root-crl}` | auditor / manager (all) / admin |
| `POST /pki/authorities`, `PATCH /pki/authorities/:id`, `POST /pki/authorities/:id/crl` | admin |
| `GET /pki/certificates`, `GET /pki/certificates/export.csv`, `GET /pki/certificates/:serial`, `GET /pki/certificates/:serial/files/{pem,chain,der,ca}` | auditor / manager (all) / admin |
| `POST /pki/requests`, `POST /pki/certificates`, `POST /pki/certificates/:serial/renew` | manager (all) / admin |
| `POST /pki/certificates/:serial/revoke` | admin |
| `GET /pki/endpoints` | auditor / manager (all) / admin |
| `POST /pki/endpoints`, `POST /pki/endpoints/probe`, `POST /pki/endpoints/:id/probe`, `DELETE /pki/endpoints/:id` | manager (all) / admin |
| `GET /pki/events`, `GET /pki/events.csv` -- any period, a page at a time ([architecture](architecture.md#records-any-period-a-page-at-a-time)) | auditor / admin |

A serial is written with or without its colons. The code is `api/src/pki/`: `pki.tool.ts`
(conflux, as a process), `pki.workspace.ts` (the directory one command runs in),
`pki.service.ts` (authorities and certificates), `pki.endpoints.ts` (probes),
`pki.controller.ts` and `pki.public.controller.ts`.
