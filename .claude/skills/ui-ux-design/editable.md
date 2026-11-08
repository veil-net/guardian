# What the API lets each role change

Rule 11 puts an edit button beside every value the API can change; rule 5 puts
none anywhere else. This is the map at the time of writing. Before relying on
it, check it against the controllers (`grep -rn "@Roles" api/src --include=*.controller.ts`)
and the hooks in `app/hooks/`: a route without a hook needs the hook first, and
a value with neither stays read-only.

Roles rank user < auditor < manager < admin; in the app they read as
`g.can.audit` (auditor+), `g.can.commission` (manager+) and `g.can.realm`
(admin). "Console control" means `!g.cliControl`: with it off, block, move and
serve are done from conflux, and those edits disappear from the console.

## Editable

| Where it shows | What changes | Route | Hook | Who | Edit as |
| --- | --- | --- | --- | --- | --- |
| Realm page title | sub-realm name | `PATCH /realms/:id` | `useRenameRealm` | admin, sub-realm only | inline text, beside the title |
| Realm page, under the title | sub-realm description | `PATCH /realms/:id` | `useRenameRealm` | admin, sub-realm only | inline textarea, beside it |
| Realm page header | archive a sub-realm | `DELETE /realms/:id` | `useArchiveRealm` | admin | destructive, confirm dialog |
| Realms page | new sub-realm | `POST /realms` | `useMintRealm` | admin, pathLen > 0 | `Steps` dialog |
| Node sheet (Overview), Machines and realm tables, a person's Machines, Owner | who answers for the machine | `PATCH /realms/:r/nodes/:id { owner }` | `useSetNodeOwner` | manager; an enabled person from `useAccounts`; a revoked machine keeps its owner (pencil disabled, reason in its tooltip) | inline select, Hand over |
| Node sheet (Overview), Compartments; Access, each machine's compartments | the node's taints | `PUT /realms/:r/nodes/:id/taints` | `useMoveTaints` | admin, console control | inline chip group, one Save |
| Node sheet (Overview), Networks | the networks it serves | `PUT /realms/:r/nodes/:id/subnets` | `useSetSubnets` | manager, console control | inline list, one Save; read (`useNodeSubnets`) only on edit, as each read is an order to the machine |
| Node sheet (Access tab), Access; Access and realm page, Blocks | block / unblock | `POST` / `DELETE /realms/:r/nodes/:id/block` | `useBlockNode`, `useUnblockNode` | admin, console control | block: destructive, confirm with reason and length |
| Node sheet, footer | revoke | `DELETE /realms/:r/nodes/:id` | `useRevokeNode` | manager | destructive, confirm |
| Node sheet, footer | fetch its manifest again | `GET /realms/:r/nodes/:id/manifest` | `useNodeManifest` | manager | outline button |
| Machines, realm, Overview and Protect pages | commission a node | `POST /realms/:r/nodes` | `useCommissionNode` | manager | `Steps` dialog |
| Access and realm page | control credential | `POST /realms/:r/control-credentials` | `useIssueControlCredential` | manager, console control off | `Steps` dialog |
| People table and a person's Profile, Role | role | `PATCH /accounts/:id` | `useUpdateAccount` | admin; not self, not protected; password mode | inline select of the role's words, Save |
| People table, Status; a person's page, beside the state | enabled | `PATCH /accounts/:id` | `useUpdateAccount` | admin; not self, not protected | Disable (destructive) or Enable beside the state, then a confirm |
| People table, Last sign-in; a person's Profile, Lockout | unlock a lockout | `POST /accounts/:id/unlock` | `useUnlockAccount` | admin; not self, not protected; brokered too; only while `lockedOut` | Unlock beside "Locked out", no confirm: it takes nothing away |
| People table, row menu; a person's Profile | reset password, sign out everywhere, delete | `POST /:id/password`, `POST /:id/sign-out`, `DELETE /:id` | `useResetAccountPassword`, `useSignOutAccount`, `useDeleteAccount` | admin; not self, not protected | "More for …" menu, or the Profile's buttons; reset and delete confirm |
| People page, Manage overview | create account | `POST /accounts` | `useCreateAccount` | admin, password mode | `Steps` dialog |
| Certificates page, Manage overview | issue a certificate | `POST /pki/certificates` | `useIssueCertificate` | manager | `Steps` dialog; a key made here handed over once |
| Certificate sheet, header; Manage overview, Certificates to renew | renew | `POST /pki/certificates/:serial/renew` | `useRenewCertificate` | manager, not revoked | dialog |
| Certificate sheet, header | revoke | `POST /pki/certificates/:serial/revoke` | `useRevokeCertificate` | admin, not revoked | destructive, type the name to confirm |
| Authorities page | new authority | `POST /pki/authorities` | `useCreateAuthority` | admin | `Steps` dialog |
| Authority card | what it is for | `PATCH /pki/authorities/:id` | `useUpdateAuthority` | admin | inline text |
| Authority card, Revocation list | lifetimes (issues for, lists valid) | `PATCH /pki/authorities/:id` | `useUpdateAuthority` | admin | inline pair of selects, one Save |
| Authority card | publish its lists | `POST /pki/authorities/:id/crl` | `usePublishCrl` | admin | outline button |
| Discover, TLS endpoints | watch, probe, probe all, stop watching | `POST /pki/endpoints`, `POST …/:id/probe`, `POST …/probe`, `DELETE …/:id` | `useWatchEndpoint`, `useProbeEndpoint`, `useProbeAll`, `useUnwatchEndpoint` | manager | dialog; ghost button; row menu |

Brokered identity (`identityMode === "brokered"`): the agency IdP owns
accounts, so only "disable" and "sign out everywhere" on a federated account
remain, and "unlock" on any account, a lockout being Keycloak's.

## Read-only, so no edit button

- A node's name, description, overlay address, public address and realm: set
  at commissioning. Changing one is a re-commission.
- A realm's range (`cidr`): nodes already hold addresses from it.
- Everything on Settings and Stack & compliance: the API has no settings
  routes; each value names where on the host it is set.
- Renewals, telemetry, flows, control, account and certificate events, and
  sign-ins: records. Their exports are the API's `.csv` links (control
  activity, Manage's Activity) or the rows on screen (Machines, Renewals).
- A person's name, username, email, last sign-in and what Keycloak still asks
  of them: Keycloak's. The API changes none of them; a reset makes Keycloak
  ask for a new password.
- What a machine serves, at rest: asking is an order to it, so Access shows
  what was last set from here (the control record), and the sheet asks only
  on edit.
- A certificate's subject, names, key, validity and authority: certified. A change
  is a new certificate (Renew, or Issue).
