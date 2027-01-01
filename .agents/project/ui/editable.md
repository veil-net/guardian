# What the API lets each role change

Rule 11 puts an edit button beside every value the API can change; rule 5 puts
none anywhere else. This is the map at the time of writing. Before relying on
it, check it against the controllers (`grep -rn "@RequirePermission" api/src --include=*.controller.ts`)
and the hooks in `app/hooks/`: a route without a hook needs the hook first, and
a value with neither stays read-only.

Two-branch Keycloak role hierarchy under `guardian-admin`: `admin ⊃ manager ⊃ user`
and `admin ⊃ auditor` (where `auditor` is standalone for auditing and compliance,
and `manager` is scoped to `all` realms or `specific` active allocated sub-realms).
In the app these read as `g.can.audit` (auditor + admin), `g.can.manage` (all-realm
manager + auditor + admin), `g.can.discover` / `g.can.realmAudit` (manager + auditor
+ admin), `g.can.protect` (user + manager + admin), `g.can.commission` (manager +
admin), and `g.can.realm` (admin). "Console control" means `!g.cliControl`: with it
off, block, move and serve are done from conflux, and those edits disappear from the
console.

## Editable

| Where it shows | What changes | Route | Hook | Who | Edit as |
| --- | --- | --- | --- | --- | --- |
| Realm page title | sub-realm name | `PATCH /realms/:id` | `useRenameRealm` | admin, sub-realm only | inline text, beside the title |
| Realm page, under the title | sub-realm description | `PATCH /realms/:id` | `useRenameRealm` | admin, sub-realm only | inline textarea, beside it |
| Realm page, its last section | archive a sub-realm | `DELETE /realms/:id` | `useArchiveRealm` | admin; no active node (disabled with the reason until then, as the API refuses it) | `EndSection`, destructive, confirm dialog |
| Realms page | new sub-realm (Create sub-realm) | `POST /realms` | `useMintRealm` | admin, pathLen > 0 | `StepsForm` dialog |
| Node sheet (Overview), Nodes and realm tables, a person's Nodes, Owner | who answers for the node | `PATCH /realms/:r/nodes/:id { owner }` | `useSetNodeOwner` | manager; an enabled internal person from `useOwnerDirectory` (`GET /accounts/owners`); a revoked node keeps its owner (pencil disabled, reason in its tooltip) | inline select, Hand over |
| Node sheet (Overview), Stream fallback | genesis stream-fallback listener settings | `PATCH /realms/:r/nodes/:id { fallback }` | `useSetNodeFallback` | manager; active genesis nodes only | inline form (carriers, TLS, port, ACME domain, HTTPS path), one Save |
| Data › Overview, Storage node sheet (Overview) | post-commission `dataZone`, `dataS3Endpoint`, and `dataMaxSize` hints | `PATCH /realms/:r/nodes/:id { dataZone, dataS3Endpoint, dataMaxSize }` | `useSetNodeStorage` | operator (`dataWrite`) in operated realm; active `dataNode: true` nodes only (`409` otherwise) | inline text (`InlineEdit`), one Save each |
| Data › Overview, Storage node sheet; Data › S3 browser | save or clear sealed S3 SigV4 credentials on a storage node | `PUT` / `DELETE /realms/:r/data/nodes/:id/s3-credentials` | `useSaveNodeS3Credentials`, `useOpenS3Session` (`save: true`), `useClearNodeS3Credentials` | operator (`dataWrite`) in operated realm; secret never echoed | `ConnectNodeS3Dialog` / `ConnectS3Sheet` with opt-in seal checkbox; `Clear saved key` confirms with `ConsequenceList` |
| Data › S3 browser | ephemeral S3 bridge session, bucket create/delete, object upload/delete | `POST/DELETE /realms/:r/data/s3/sessions*` | `useOpenS3Session`, `useCloseS3Session`, `useCreateS3Bucket`, `useDeleteS3Bucket`, `usePutS3Object`, `useDeleteS3Object` | human callers require `data-nodes:write` / `operator` to open interactive S3 sessions (matching `DataS3Controller.createSession`); service accounts (excluding `owned-nodes`) with `data-nodes:read` and realm `viewer` access may open sessions without `save: true`, ephemeral credentials, or `taints`; human `auditor`, read-only `scoped-manager`, and `user` are refused `403` | toolbar buttons, streaming upload via BFF, `DeleteS3BucketDialog` / `DeleteS3ObjectDialog` with `ConsequenceList` |
| Data › Buckets & Data › Policies & holds | register bucket (with optional 1-click physical bucket creation), edit description/resilience (`ResidencyPicker`), ACL policy wizard (`DataPolicyWizard`, preserving existing rule expiry dates and showing `IdpProvenanceBadge`), WORM hold / suspect-caller freeze, lift freeze, inline IdP group mappings (`IdpPolicyMappingsPanel`) | `POST/PUT/DELETE /realms/:r/data/{buckets,acls,freezes}*`, `POST .../acls/simulate` | `useCreateDataBucket`, `useUpdateDataBucket`, `useDeleteDataBucket`, `useCreateDataAcl`, `useUpdateDataAcl`, `useDeleteDataAcl`, `useSimulateDataAcl`, `useCreateDataFreeze`, `useDeleteDataFreeze`, `useIdpMutations` | operator (`dataWrite`) in operated realm; decoy redirect `admin` only (`dataDecoy`); `auditor` read-only with redacted taints; IdP mappings `admin` only (`idpWrite`) | `StepsForm` wizards (`RegisterBucketWizard`, `DataPolicyWizard`, `DataFreezeWizard`), `ResidencyPicker`, `InlineEdit`, `ConsequenceList` dialogs, `IdpPolicyMappingsPanel` |
| Data › Activity | export filtered data-operation audit log as RFC-4180 CRLF CSV | `GET /data/audit.csv` / `GET /realms/:r/data/audit.csv` | `dataAuditCsvHref` (link, never fetch) | `user` (owned nodes), `auditor`, `manager`, `admin` | outline `Export CSV` anchor button |
| Node sheet (Overview), Compartments; Access, each node's row of the reach grid | the node's taints | `PUT /realms/:r/nodes/:id/taints` | `useMoveTaints` | admin, console control | inline chip group, one Save |
| Node sheet (Overview), Networks | the networks it serves | `PUT /realms/:r/nodes/:id/subnets` | `useSetSubnets` | manager, console control | inline list, one Save; read (`useNodeSubnets`) only on edit, as each read is an order to the node |
| Node sheet (Access tab), Access; Access and realm page, Blocks | block / unblock | `POST` / `DELETE /realms/:r/nodes/:id/block` | `useBlockNode`, `useUnblockNode` | admin, console control | block: destructive, confirm with reason and length |
| Node sheet, footer | revoke | `DELETE /realms/:r/nodes/:id` | `useRevokeNode` | manager, active nodes | destructive, confirm |
| Agent page, Setup, What it does | a task on or off; whether the agent may block | `POST /agent/tasks/:task/on`, `…/off`, `PUT /agent/account/block` | `useTurnOnTask`, `useTurnOffTask`, `useSetBlockNodes` | the agent's owner: hunting a manager's; the plan and report and blocking an admin's (left out while off for a manager; a switch that is on can always go off) | inline `Switch`; the first turn-on a `StepsForm` dialog with its secret shown once |
| Agent page, Setup, beside the account | the agent's realms; renew an expired account | `POST /agent/tasks/:task/on { realmScope, realmIds }` on a task already on (the API re-scopes it, and renews for a year an end it gave that is within a month or past, an expired one with a new secret shown once; an end an admin set, `expiryByAdmin`, is never renewed, and the notice says an admin moves it) | `useTurnOnTask` | the agent's owner: every realm or chosen sub-realms, a scoped manager those they operate; pencil disabled, with why, while no task is on | inline (`Segmented` and `SubRealmMultiSelect`), one Save; Renew in the expired notice |
| Agent page, Setup | how often each task runs; the redirect addresses; rotate the secret; unlink a client | `PUT /agent/tasks/:task`, `PUT /agent/account/redirects`, `POST /agent/account/rotate`, `DELETE /agent/account/links/:id` | `useSetAgentCadence`, `useSetAgentRedirects`, `useRotateAgentSecret`, `useUnlinkClient` | the agent's owner | inline select; inline list, one Save; rotate and unlink confirm with their consequences |
| A finding's sheet, footer and Suggested actions | acknowledge, not a threat, resolve, open again; a step marked done | `POST /realms/:r/findings/:id/status`, `POST …/actions/:index/done` | `useSetFindingStatus`, `useFindingActionDone` | manager or admin operating the finding's realm (disabled, with who may, for one who only views it) | footer buttons; Mark done beside the step |
| Node sheet, footer (revoked) | delete permanently | `DELETE /realms/:r/nodes/:id/permanent` | `useDeleteNode` | manager, revoked nodes | destructive, confirm typing the node's name |
| Node sheet, footer | fetch its manifest again | `GET /realms/:r/nodes/:id/manifest` | `useNodeManifest` | manager (in permitted realms), admin, and `guardian-user` (for owned active nodes only) | outline button |
| Nodes, realm, Overview and Protect pages | commission a node | `POST /realms/:r/nodes` | `useCommissionNode` | manager | `StepsForm` dialog |
| Access header and realm page | control credential | `POST /realms/:r/control-credentials` | `useIssueControlCredential` | manager, console control off | `StepsForm` dialog |
| People table (Role column) and a person's Profile, Role & Realm scope | role and manager realm scope (`all` / `specific`) | `PATCH /accounts/:id` | `useUpdateAccount` | admin; not self, not protected; role in password mode, realmScope for `guardian-manager` | People table shows role edit inline and manager `realmScope` as a read-only sub-label; editing `realmScope` lives on the person's Profile page |
| People table, State; a person's Account actions | enabled | `PATCH /accounts/:id` | `useUpdateAccount` | admin; not self, not protected | Disable (destructive) or Enable beside the state, or among the account's actions, then a confirm with its consequences |
| People table, State; Manage overview, Accounts needing attention; a person's Needs attention and Sign-in, Lockout | unlock a lockout | `POST /accounts/:id/unlock` | `useUnlockAccount` | admin; not self, not protected; brokered too; only while `lockedOut` | Unlock beside "Locked out", no confirm: it takes nothing away |
| People table, row menu; a person's Account actions | reset password, sign out everywhere, delete | `POST /:id/password`, `POST /:id/sign-out`, `DELETE /:id` | `useResetAccountPassword`, `useSignOutAccount`, `useDeleteAccount` | admin; not self, not protected | "More for …" menu, or the account's actions (an end section); reset and delete confirm with their consequences |
| Sub-realm page, Members | allocate, provision, update, or remove scoped `guardian-manager` accounts | `POST/PATCH/DELETE /realms/:id/members*` | `useAddRealmMember`, `useProvisionScopedAccount`, `useUpdateRealmMember`, `useRemoveRealmMember` | admin, active sub-realms (`depth > 0`) | dialog & row actions |
| Manage, Service accounts | create, edit, rotate secret, revoke MCP `guardian-sa-*` service accounts on the 17-resource `<resource>:read\|write` catalogue | `POST/PATCH/DELETE /service-accounts*`, `POST …/rotate` | `useCreateServiceAccount`, `useUpdateServiceAccount`, `useRotateServiceAccount`, `useDeleteServiceAccount` | admin | `ServiceAccountSheet` slide-over panel (shadcn `Sheet`, `Combobox`, `Switch`) & row actions |
| Manage › Integrations, Connectors | create, edit, sync, or delete IdP connectors (secrets omitted when left blank to keep existing) | `POST/PUT/DELETE /idp/connectors*`, `POST …/sync` | `useIdpMutations` (`createConnector`, `updateConnector`, `deleteConnector`, `syncConnector`) | admin (`idpWrite`) when `overlay.idpConnectors=true`; `auditor` read-only (`idpRead`) | dialog & row actions (`Edit`, `Sync`, `Delete` with confirm) |
| Manage › Integrations, Identity links | upsert, edit (including `userDisabled`), or remove external identity-to-node links; filter by `connectorId`/`realmId` | `GET /idp/links?connectorId&realmId`, `POST /idp/links`, `DELETE /idp/links/:id` | `useIdpLinks`, `useIdpMutations` (`upsertLink`, `deleteLink`) | admin (`idpWrite`) when enabled; `auditor` read-only (`idpRead`) | dialog & row actions (`Edit`, `Remove` with confirm); `NativeSelect` filters |
| Manage › Integrations, Policy mappings (and inline `IdpPolicyMappingsPanel` on Data › Policies & holds & Network › Policies) | create, edit, delete, dry-run preview, or compile group-to-AnchorID mappings; filter by `connectorId`/`realmId` | `GET /idp/mappings?connectorId&realmId`, `POST/PUT/DELETE /idp/mappings*`, `POST …/compile` | `useIdpMappings`, `useIdpMutations` (`createMapping`, `updateMapping`, `deleteMapping`, `compileMapping`) | admin (`idpWrite`) when enabled; `auditor` read-only (`idpRead`) | shared `IdpMappingDialog`, `IdpCompilePreviewDialog`, `ConsequenceList` delete confirm; `NativeSelect` filters |
| Manage › Integrations, Realm & workload | update per-realm credential lifetime cap, posture-on-renew requirement, and OIDC workload JWT settings | `PUT /idp/realms/:id/settings` | `useIdpRealmSettings`, `useIdpMutations` (`updateRealmSettings`) | admin (`idpWrite`) when enabled; `auditor` read-only (`idpRead`) | inline form scoped by realm select, Save |
| Manage › Integrations, SIEM forwarders | create, edit (name, enabled, endpoint URL, event types, enrichment, blank-to-keep auth token), delete, or export now | `POST/PUT/DELETE /idp/siem*`, `POST …/export` | `useSiemForwarders`, `useIdpMutations` (`createForwarder`, `updateForwarder`, `deleteForwarder`, `exportForwarder`) | admin (`idpWrite`) when enabled; `auditor` read-only (`idpRead`) | dialog & row actions (`Edit`, `Export now`, `Delete` with confirm) |
| Stack & compliance | replace `bootstrap-admin` with break-glass admin; attest/clear post-install & IdP outage drill records | `POST /guardian/checklist/bootstrap-admin/replace`, `POST/DELETE /guardian/checklist/:key*` | `useReplaceBootstrapAdmin`, `useAttestChecklist`, `useClearChecklist` | admin | dialog |
| People page, Manage overview | create account | `POST /accounts` | `useCreateAccount` | admin, password mode | `StepsForm` dialog |
| Certificates page, Manage overview | issue a certificate | `POST /pki/certificates` | `useIssueCertificate` | manager (own) / admin | `StepsForm` dialog; a key made here handed over once |
| Certificate sheet, footer; Certificates, row menu; Manage overview, Certificates to renew; a person's Certificates and Needs attention | renew | `POST /pki/certificates/:serial/renew` | `useRenewCertificate` | manager (own) / admin, not revoked | dialog |
| Certificate sheet, footer; Certificates, row menu | revoke | `POST /pki/certificates/:serial/revoke` | `useRevokeCertificate` | manager (own) / admin, not revoked | destructive, its consequences, type the name to confirm |
| Authorities page | new authority | `POST /pki/authorities` | `useCreateAuthority` | manager (own) / admin | `StepsForm` dialog |
| Authority card, Purpose | what it is for | `PATCH /pki/authorities/:id` | `useUpdateAuthority` | manager (own) / admin | inline text |
| Authority card, Default validity | lifetimes (certificates, revocation lists) | `PATCH /pki/authorities/:id` | `useUpdateAuthority` | manager (own) / admin | inline pair of selects, one Save |
| Authority card, Revocation list | publish its lists | `POST /pki/authorities/:id/crl` | `usePublishCrl` | manager (own) / admin | outline button |
| Discover, TLS endpoints | watch, probe, probe all, stop watching | `POST /pki/endpoints`, `POST …/:id/probe`, `POST …/probe`, `DELETE …/:id` | `useWatchEndpoint`, `useProbeEndpoint`, `useProbeAll`, `useUnwatchEndpoint` | manager (own) / admin | dialog; ghost button; row menu |
| Tests page and a test's sheet, Owner | who answers for a test | `PATCH /audit/tests/:id { owner }` | `useConfigureAuditTest` | admin; an enabled account, or nobody | inline select of the enabled people, Save |
| Tests page and a test's sheet, Deadline | the days it may stay wrong, past which it reads overdue | `PATCH /audit/tests/:id { deadlineDays }` | `useConfigureAuditTest` | admin; 1 to 365 days, or none | inline number, empty for none, Save |
| Tests page header | run every test now | `POST /audit/tests/run` | `useRunAuditTests` | admin | primary button, no confirm: it takes nothing away |
| Evidence page, Audit overview, Controls and a requirement's sheet, the palette; an aborted pack's Build again (Evidence, the overview) | build a signed pack | `GET /audit/packs/new?from&to&frameworks&realms` | `packHref` (a link, never a fetch) | auditor | `StepsForm` dialog whose last action, Build and download pack, is the link; Build again opens it on the aborted pack's frameworks, period and realms |
| Evidence page, Signing keys | rotate the keys | `POST /audit/signing-keys/rotate` | `useRotateSigningKeys` | admin | outline button; a confirm whose `ConsequenceList` says the active keys are retired, the old keys stay listed and earlier packs still check, and a retired key is not made active again |
| Reviews page, the palette | start an access review | `POST /audit/reviews` | `useStartReview` | admin | dialog: an optional title and period |
| A review, each account's Decision | keep, change or remove, with a note | `PATCH /audit/reviews/:id/items/:accountId` | `useDecideReviewItem` | admin; an open review; never one's own row; an admin's row not by the starter while another admin is enabled | inline radios and note, Save decision; a refused pencil stays, disabled, with the API's words |
| A review's header | close it | `POST /audit/reviews/:id/close` | `useCloseReview` | admin; every other row decided; not the starter while another admin is enabled | button beside the CSV, disabled with the reason beside it; a confirm whose `ConsequenceList` says what closing means, then when it closes with no independent reviewer |
| Auditors page, the palette | open an audit | `POST /audit/audits` | `useCreateAudit` | admin | `StepsForm` dialog: name and frameworks, period, review |
| An audit, Members | admit an outside auditor; remove one | `POST /audit/audits/:id/members`, `DELETE …/members/:subject` | `useAuditMember` | admin; an enabled account holding guardian-external-auditor; an open audit | a select of those accounts and Admit (disabled with the reason beside it when there is none); Remove, destructive, with a confirm whose `ConsequenceList` says what removing does |
| An audit, its last section | close it | `POST /audit/audits/:id/close` | `useCloseAudit` | admin; an open audit | `EndSection` (Close audit, destructive); a confirm that says how many requests stay unsettled and, as a `ConsequenceList`, that nothing more is written, what stays readable, and that it is not opened again |
| An audit, its requests | raise one; accept or reject an answer | `POST /audit/audits/:id/requests`, `…/requests/:r/decision` | `useAuditRequest` | the audit's own outside auditors; accept or reject only an answered request | dialog (title and what is asked); Accept and Reject on the request, disabled with the reason until it is answered |
| An audit, its requests | answer, pointing at evidence; comment | `POST …/requests/:r/answer`, `…/comments` | `useAuditRequest` | answer: admin; comment: admin or the audit's own auditors; an open audit | inline answer with the evidence it points at (the audit's own items, as the API accepts no other), Send answer; inline comment |

Brokered identity (`identityMode === "brokered"`): the agency IdP owns
accounts, so only "disable" and "sign out everywhere" on a federated account
remain, and "unlock" on any account, a lockout being Keycloak's.

## Read-only, so no edit button

- A node's name, description, overlay address, public address and realm: set
  at commissioning. Changing one is a re-commission.
- A realm's range (`cidr`): nodes already hold addresses from it.
- Settings and the configuration values on Stack & compliance: the API has no
  settings mutation routes (only `/guardian/checklist/*` for admin post-install
  and compliance records); each configuration value names where on the host it
  is set.
- Renewals, telemetry, flows, control, account and certificate events, and
  sign-ins: records. Their exports are the API's `.csv` links (control
  activity, Manage's Activity) or the rows on screen (Nodes, Renewals).
- A person's name, username, email, last sign-in and what Keycloak still asks
  of them: Keycloak's. The API changes none of them; a reset makes Keycloak
  ask for a new password.
- What a node serves, at rest: asking is an order to it, so Access shows
  what was last set from here (the control record), and the sheet asks only
  on edit.
- A certificate's subject, names, key, validity and authority: certified. A change
  is a new certificate (Renew, or Issue).
- Audit's catalogue: guardian's mapping is data in the API, versioned with
  guardian and changed like code; each requirement's status is worked out from
  its tests. Neither is set from the console.
- A test's status, since and findings; a pack, its manifest and signatures; a
  signing key's fingerprint; an access review's rows as they stood when it
  began: records. Their exports are links.
- An audit's name, frameworks and period: set when it is opened. A closed
  audit is read, its writes disabled with the reason; the API has no route that
  opens one again.
- Per-object shard placement inside Anchor's encrypted storage pool: Anchor
  does not expose per-object shard locations to Guardian, so bucket and S3
  browser views show bucket-level resilience/residency targets only.
