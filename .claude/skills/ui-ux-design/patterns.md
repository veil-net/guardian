# Patterns

The composites every page shares. Each lives once in `app/components/console/`
and is reused; none touches `components/ui/`. Read the file before using it:
the code is the reference, and this page says when to reach for which.

| Need | Use | File |
| --- | --- | --- |
| A page's title, one line, actions, its why, pinned as the page scrolls | `Page`, `PageHeader` (`info` prop); a header of its own, `StickyHeader` with `HeaderFold` (a realm's page) | `primitives.tsx` |
| Helper text on demand | `InfoTip`; a field's label with its tip, `LabelWithInfo` | `info-tip.tsx` |
| Edit a value where it shows | `InlineEdit`, or `EditButton` + `EditForm` + `useEditing` | `inline-edit.tsx` |
| A flow in steps | `StepsForm` + `StepsReview` + `useSteps`, in a `DialogContent` with `stepsDialog`; `submitHref` when the last action is a link the browser follows (a pack) | `steps.tsx` |
| One choice among a few cards | `ChoiceList` | `choice-list.tsx` |
| The bar over a big table | `DataToolbar`, `TableSearch`, `TableRefresh`, `NoMatch` | `data-toolbar.tsx` |
| Pages of rows | `usePager`, `DataPager` | `data-pager.tsx` |
| Refreshing what a table reads | `useRefresh`, or one built on it: `useRefreshFleet`, `useRefreshTelemetry`, `useRefreshManageRecords` (`use-console.ts`), `useRefreshRenewalRecord`, `useRefreshAccounts`, `useRefreshCertificates`, `useRefreshControl`, `useRefreshNodeFlows`, `useRefreshRealmFlows`, `useRefreshInventories`, `useRefreshInventoryMachines`, `useRefreshAuditTests`, `useRefreshCatalogue`, `useRefreshPacks`, `useRefreshReviews`, `useRefreshAudits` | `hooks/` |
| A node row on a phone | `NodeListItem` (its state's dot and word, its credential's meter) | `node-list.tsx` |
| A node as Protect says it: its state, how it is reached, its credential, its observer, its owner, why it needs someone | `machineState` + `StateMark` (the dot and the word), `reachedText`, `REACH_WORD`, `CredentialMeter`, `observerOf`, `ownerName`, `careOf`; a link to Nodes with its filter, realm and owner, `machinesHref` | `protect/vocabulary.tsx` |
| Who answers for a node, edited in place | `OwnerEdit` (a manager's pencil, an enabled person, Hand over); the people the role may read, `usePeople` | `protect/owner.tsx` |
| Where a node sits, moved in place | `CompartmentsEdit` (the sheet's row, each node on Access) | `node-controls.tsx` |
| A person as Manage says them: their state, their role in a word, their square, their page; what they own, commissioned and issued; what an admin may change on them | `personState` + `PersonStateMark` (Active, Pending setup, Disabled), `roleWord`, `roleSaid`, `ROLE_WHAT`, `Initials`, `personHref`, `ownedBy`, `commissionedBy`, `issuedBy`, `changeable`, `peopleHref` | `manage/vocabulary.tsx` |
| What an admin changes on a person, beside the value | `RoleEdit` (the role in place), `EnableButton` (Disable or Enable beside the state; `quiet` in a row), `Lockout` (Locked out and Unlock), `AccountActions` (the row's menu), `useSignOutEverywhere` | `manage/person-controls.tsx` |
| Manage's record, said one way: accounts, certificates, sign-ins, Keycloak, a person's nodes | `accountEntry`, `pkiEntry`, `signInEntry`, `keycloakEntry`, `machineEntries`, `newestFirst`; `ActivityList` (an overview's or a person's run), `OutcomeMark`, `RecordBadge`, `Actor`, `entryMeta`; the lookups, `useActivityContext` | `manage/activity.tsx` |
| Issue certificate and New authority, by role, disabled with the reason | `IssueCertificateButton`, `NewAuthorityButton`, `useCertBlock` | `certificates/actions.tsx` |
| A certificate's time left, as a credential's reads | `CertExpiry` (the meter and the days), `certShort`; the Certificates page with its filters, `certificatesHref` | `certificates/vocabulary.tsx`, `certificates/certificates-tab.tsx` |
| A page's headline figures in one ruled card | `FigureStrip` (`href` makes the name a link stretched over its cell; `children` a sparkline; columns past two by `className`) | `primitives.tsx` |
| The overlay's last hour, a realm's or every realm's | `HourCard` with `useRealmHour` or `useRealmHours`; a figure's line, `Sparkline` | `protect/overview-panels.tsx`, `hooks/use-telemetry.ts` |
| Realms and their nodes as a tree | `NetworkMap`, `RealmBox` (the name leads to the realm, each chip opens its node), `MapLegend` | `protect/overview-panels.tsx` |
| A summary's figures inside a card: its headline, its small figures, a mix | `KeyFigure` (`size="lg"` a card's headline; no `label` when its note says what it is), `FigureList`, `MixBar` (parts in tones, words in `label`) and `MixLegend` (each part's dot, name and count) | `primitives.tsx` |
| How a whole splits by one thing: who must change, each protocol, each key | `BarList` (a name, a meter named for it, a figure; the name may be a link) | `primitives.tsx` |
| A record read line by line: a handshake's facts | `FactList ruled` | `primitives.tsx` |
| A card that opens a page | `LiftLink` | `primitives.tsx` |
| A link in running text or a panel header ("All nodes") | `linkText` (`text-sm`; a call site adds its weight or size with `cn`) | `primitives.tsx` |
| A button the role may use but the state forbids, its reason in a tooltip | `Blocked` (`reason`; none, and the button alone) | `primitives.tsx` |
| A count and its noun ("3 nodes"); a route segment as an id | `plural`, `decodeSegment` | `lib/guardian/format.ts` |
| What a dialog showed, kept while it closes and forgotten after; one that hands something over once (a key, a credential) | `useLatest` (its `forget` from `onOpenChangeComplete`), `useOnce` (`hold`, `done`, `dialog`) | `hooks/use-latest.ts` |
| A card's or sheet's facts | `FactGrid` (name over value; `wide` a row, `two` two columns); `FactList` for a narrow column; `FactFlow` in a narrow card, names over values that wrap rather than sit in a fixed grid (`stack` one under another, `mono` per fact) | `primitives.tsx` |
| Copy a command, digest or pin from beside it | `CopyButton` (ghost icon, tick when done, toast when the browser refuses) | `copy-button.tsx` |
| A filter across a phone's width | `Segmented listClassName="max-sm:w-full"` | `primitives.tsx` |
| A PQC risk tier | `RiskBadge` (the soft badge of its tier, `riskBadge` in `tone.ts`; `short` where a column or filter already says "risk"); its words, `RISK_LABEL` | `inventory/vocabulary.tsx` |
| Who must change, a key exchange and its class, a protocol group | `WHO_LABEL`, `WhoMustChange`, `KeyExchange` (group in mono, `ClassTag` beside it: the class's words with its mark, never a badge), `protocolGroup` | `inventory/vocabulary.tsx`, `inventory/connections.tsx`, `certificates/vocabulary.tsx` |
| The realm a page reads | `useScopedParams` (the page's choices in the address, the realm the top bar's scope), `RealmScope` (the top bar's select; on a phone, `PageHeader`'s `scope`), `useRealmScopeSync`; the scope, `useScopeStore` | `realm-scope.tsx`, `stores/scope.ts` |
| What a Discover page reads: the window, where seen, the policy | `useAddressParams` (the choices in the address), `PolicyChoice`, `WindowChoice`, `SourceChoice`, `ExportMenu`; the data, `useScopedInventory` | `discover/scope.tsx`, `hooks/use-inventory.ts` |
| A page a role may not read | `NeedsAuditor` (its header, and why not) | `discover/scope.tsx` |
| A table's rows, faded in on a filter or page | `TableRows animateKey` | `primitives.tsx` |
| The marker of a chosen tab or filter | `ActiveThumb` + `thumbTrigger` (built into `Segmented`) | `primitives.tsx` |
| A good-news mark or a role | `Badge variant="secondary" className={softBadge}` (`toneBadge.ok`) | `primitives.tsx` |
| A status badge, by its level | `Badge variant="outline" className={toneBadge[tone]}` | `lib/guardian/tone.ts` |
| A meter of time left: a credential, a certificate, a delegation | `Meter tone={meterTone(tone)}` (healthy is the accent) | `primitives.tsx`, `lib/guardian/tone.ts` |
| A part whose read is in flight | `Loading`; the whole console, `ConsoleGate`'s skeleton | `primitives.tsx`, `console-gate.tsx` |
| Jump to a page, realm, node or action | `CommandPalette`, in the header (⌘K, Ctrl+K) | `command-palette.tsx` |
| The products and their pages, for the rail, the sidebar, the tab bar, the palette and the breadcrumb | `useNavPages`: `products` (by role), `deployment`, `locate(path)`, `name(path)` | `components/nav-pages.tsx` |
| A phone's way between products | `TabBar` | `components/tab-bar.tsx` |
| A phone's way to a product's own pages | `ProductPages`, at the top of the product's overview | `components/product-pages.tsx` |
| The current product on the rail, the current page in the sidebar | `NavMark` (its `layoutId`: one per rail) + `navButton`; `ProductNav`, `HomeNav` | `components/nav-main.tsx`, `components/app-sidebar.tsx` |
| The account: who, role, idle, theme, sign out | `AccountMenu place="rail"` (wide) or `place="header"` (phone, with Stack & compliance and Settings) | `components/nav-user.tsx` |
| Audit's words: a status as its dot and word (`Mark`) for a test (`testSaid`), a requirement (`CONTROL_SAID`), a pack, a request, a gap; a decision; a framework's short name; how far an item reaches; a period; what a pack holds; what a test or item bears on; Audit's links with their address choices | `Mark`, `testSaid`, `testOrder`, `CONTROL_SAID`, `COVERAGE_WORD`, `PACK_SAID`, `REQUEST_SAID`, `GAP_SAID`, `DECISION_WORD`, `frameworkWord`, `reachOf` + `REACH_WORD`, `periodWords`, `dayStart`/`dayAfter`, `packItems`, `requirementsOf`/`requirementsFor`, `testsHref`, `controlsHref`, `evidencePageHref`, `reviewsHref`, `auditHref` | `audit/vocabulary.tsx` |
| What changes on a test, beside its value | `TestOwnerEdit`, `TestDeadlineEdit` (admin, in place), `Overdue`, `RunTestsButton` (manager), `TestStatusCell` | `audit/test-controls.tsx` |
| A test, a requirement, opened from its row | `TestSheet`, `ControlSheet` (each in the address: `?test=`, `?control=`) | `audit/test-sheet.tsx`, `audit/control-sheet.tsx` |
| A signed pack in steps, and rotating its keys | `EvidencePackDialog` (the `evidence-pack` overlay, opened on frameworks, a period and a realm), `RotateKeysDialog` | `audit/pack-dialog.tsx` |
| An access review's separation of duties, said before anyone acts | `refusalToDecide`, `decidable`, `closing`, `useAdminsNow` (the enabled admins now, as the API counts them); `DecisionEdit` (in place, a refused pencil disabled with the API's words), `StartReviewDialog`, `CloseReviewDialog` | `audit/review-controls.tsx` |
| The auditor workspace | `NewAuditDialog`, `AuditMembers`, `RequestItem`, `RaiseRequestDialog`, `AuditEvidence`, `auditorOf`, `closedReason` | `audit/workspace.tsx` |
| Who the operator is, without reading the fleet | `useOperator` (role, `can`, `externalAuditor`, `flash`) | `hooks/use-console.ts` |
| An outside auditor's whole console | `OutsideShell` | `components/outside-shell.tsx` |
| Motion | `enter`, `stagger`/`staggerItem`, `slide`, `rowsIn`, `lift`, `collapse`, `fill`, `swap`, `stepMotion`, `ConsoleMotion` | `motion.tsx` |

## Wording

The console is a security product read by operators, administrators and
auditors. Its copy is precise, neutral and the same everywhere:

- **Standard terms, one per concept**, in the title, column, filter, tooltip,
  toast and aria-label alike. A conflux instance is a **node** (it may run in a
  container), never a machine; the network it runs on is the **host network**;
  the other is the **overlay**. Traffic with no cryptographic protocol has **no
  cryptography**; a TLS NULL suite is a **NULL cipher suite**; never "in the
  clear". A node that has sent nothing recently is **Not reporting**, its last
  contact **Last seen**; what is not yet measured is **Unknown**.
- **Sentence case** for every label, heading, button, tab and toast; capitals
  only for proper nouns, the products (Overview, Discover, Protect, Manage,
  Audit), standards and algorithms (TLS, ML-KEM, FIPS 203) and acronyms.
- **Buttons name the action** ("Revoke node", "Create audit", "Export CSV");
  labels are nouns. A secret that cannot be fetched again says "Shown once.
  Copy it now; it cannot be retrieved later." and is acknowledged with
  **Done**. A secret that can be fetched again (a node's manifest, logged)
  says so instead.
- **Facts, not narrative**: no personification ("guardian keeps it nowhere"),
  idioms, rhetorical turns or first person. A confirmation says what will
  happen and whether it can be undone; an empty state says what is missing and
  the action that fills it; an error says what failed and what to do.
- **A page a role may not read** says "Auditor role required" and that it is
  available to the Auditor, Manager and Admin roles.
- **Accessible names are copy**: aria-label, title and sr-only text follow the
  same rules, and the specs select by them.

## Button roles

| Role | Variant | Size | Examples |
| --- | --- | --- | --- |
| The one main action of a page, dialog, sheet or step | `default` | `default`; `lg` as a phone's main action | Commission node, Next, Save, Commission and sign |
| A secondary action beside it | `outline` | same as its primary | Back, Download manifest again, Unblock, Enable |
| Leaving without doing anything | `outline` in a confirmation; `ghost` in a step flow, where Back is the outline | same as its primary | Cancel |
| An icon-only or in-row action | `ghost` | `icon-xs` (edit pencil), `icon-sm` (refresh), `icon` (row menu) | pencil, refresh, more |
| Cuts something off or removes it | `destructive` | `default`; `sm` in a row | Revoke, Block, Disable, Archive, Delete |
| Navigation inside text or a panel header | `link` plus `dark:text-sidebar-primary`, or a `Link` with `text-primary dark:text-sidebar-primary` | — | All nodes, Edit (in a review) |

- One `default` per region. Two primaries side by side means one is `outline`.
- A destructive button sits apart from the primary (the far end of a footer, or
  beside the value it changes) and opens a confirmation that names the
  consequence.
- Icons lead the label (`data-icon="inline-start"`) for create, download and
  block; a plain verb ("Save", "Cancel") has none.
- Pending: the `Spinner` or a present-tense label ("Signing…", "Moving…").
- A button that disables itself while its request is in flight, inside a dialog
  or sheet, takes `focusableWhenDisabled` and `className="data-disabled:opacity-50"`.
  A plain `disabled` drops focus to the page, and the next Escape then closes
  the sheet under the dialog too.
- A disabled button's reason is `Blocked`: a `Tooltip` on a focusable wrapper
  `span` (`views/realms.tsx`, New sub-realm), never a `title`.
- In a table, a loud per-row action (Disable) shows with its row under a
  pointer or keyboard focus and always on touch: see `rowAction` in
  `views/accounts.tsx`. The pencil is quiet and always shows.

## InfoTip

Opens on hover, keyboard focus and tap. Put it **beside** a label, never inside
it: inside, its name joins the field's name ("Compartments About
compartments"). `PageHeader` takes `info={{ label, text }}`; a field uses
`LabelWithInfo`; a panel or card title wraps the title and the tip in a `span`
or the title element itself. One or two short sentences. Inside a link (a
realm card) there is no tip, since a button cannot sit in a link: shorten the
text instead.

## InlineEdit

- A text value: `InlineEdit` with `label` (lowercase: "name"), `value`,
  `canEdit`, `onSave` (a hook's `mutateAsync`), optional `validate`,
  `multiline`, `maxLength`. Children are the value at rest.
- Anything else (a select, a list, a form with facts above it): `useEditing()`
  for `editing`, `open`, `close` and the `pencil` callback ref, then
  `EditButton` at rest and `EditForm` in edit, inside
  `<AnimatePresence mode="wait" initial={false}>`. Seed the draft when the
  pencil opens, or key the form on the data it edits.
- `EditForm` gives Save and Cancel, Enter to save, Escape to cancel without
  closing the sheet or dialog around it, the refusal as `role="alert"`, and
  `aria-label="Edit <label>"` so tests and screen readers find it. Name the
  save for what it does when "Save" undersells it ("Move", "Serve these").
- After a save or cancel, focus returns to the pencil. Toast what happened in a
  few words (`g.flash`).
- A read that is an order to the node (its networks) is asked only
  when the operator opens the edit, never at rest.

## Steps

`useSteps(count)` holds the step and its direction. `StepsForm` is the whole
dialog body: the title and one line, numbered steps (done ones lead back) or
"Step 2 of 4 · Identity" on a phone, the step sliding in, the problem under
it, and Cancel, Back and Next, or the action on the last step. It is one
`form`: Enter is Next, and on the last step it is the action. Pass `check(at)`
for each step's rules and `blocked` for a state that stops the whole flow.
`StepsReview` is the last step: every choice with an Edit back to its step,
and what to know before acting as its children. The worked examples:
`commission-dialog.tsx`, `realm-dialogs.tsx` (new sub-realm),
`account-dialogs.tsx` (create account), `control-credential.tsx`, and Audit's
`pack-dialog.tsx` (an evidence pack) and `workspace.tsx` (open an audit).

- a last action that is a file the browser saves (a pack, built as it
  downloads) is a link, never a fetch: `submitHref`, its `onSubmit` run as the
  link is followed (`false` stops it), and the dialog closed only after, or the
  link goes from under the click;
- dates and numbers are checked by the step, with the problem under it: no
  `min`/`max` on an input inside a step's form, which the browser would refuse
  to submit with a bubble of its own instead;

- each step checks itself before Next, with the API's rules, and shows the
  problem under its fields;
- the last step reviews every choice, each with an Edit back to its step, and
  re-checks before it submits;
- a state that blocks the whole flow (the signer down) is said at the top and
  disables Next from the first step;
- a few choices with a line each (a realm, a role) are a `ChoiceList`, not a
  select.

## Table toolbar

```tsx
const refresh = useRefreshFleet()          // or useRefreshAccounts(), or a new one built on useRefresh
…
<DataToolbar>
  <TableSearch value={query} onChange={setQuery} placeholder="Name, address or AnchorID" label="Search nodes" />
  <Segmented label="Filter nodes" value={filter} onValueChange={setFilter} items={…with counts} />
  <NativeSelect size="sm" aria-label="Owner" …>…</NativeSelect>
  <TableRefresh refresh={refresh} label="Refresh nodes" />
</DataToolbar>
<Table>
  <TableHeader>…</TableHeader>
  <TableRows animateKey={`${filter}|${realm}|${pager.page}|${pager.size}`}>…</TableRows>
</Table>
{rows.length === 0 && <NoMatch onClear={narrowed ? clear : undefined}>No node matches.</NoMatch>}
<DataPager pager={pager} />
```

- `usePager(rows, size, resetKey)`: put every filter and the search in
  `resetKey`, so a change returns to page 1.
- `TableRows` in place of `TableBody`: its `animateKey` is the filters, the
  page and the page size, never the search (a fade per keystroke flickers)
  and never anything a poll changes.
- The header row is quiet: `tableHeadRow`, `tableHead` (sentence case, muted,
  on the card).
- A refresh hook refetches exactly the keys the table reads (`exact`), never the
  cache around them. Polling stays `FleetPoller`'s.
- `NoMatch` sits under the table, not in it, so the phone list and the table
  share one message.
- A paged log (account activity, control activity) gets the search and the
  refresh, even with four columns.
- A table narrowed by several things at once (the inventory's connections)
  takes facets beside it: a titled group of checkboxes per filter, each with
  what choosing it would leave. Each active facet is a chip in the toolbar with
  a button that removes it, and Clear filters clears them all. Below `lg` the
  facets open from a Filters button in the toolbar (`collapse`). Every facet
  sits in the address, as a comma-separated list.
- **A table panel fits the window** from `md` up (`dataPanel` on the card,
  `dataPanelBody` on what holds the table between the toolbar and the pager),
  under the pinned page header, whose height `StickyHeader` keeps in
  `--page-header`: the toolbar, the column header row and the pager stay in
  place while rows scroll inside, and a facet column beside it (`filterRail`)
  scrolls on its own, never stretching the panel or the page. Nothing between
  the body and the table scrolls on its own (no `overflow-x-auto` wrapper), or
  the header row sticks to that instead. On a phone the page scrolls as a
  whole.

## Phone list

Below `md` a many-column table becomes a list of whole-row buttons, and the
table hides (`max-md:hidden`, the list `md:hidden`). Both render; locators by
role skip the hidden one, so `Open <name>` stays one button per viewport. A
row's name is its visible text with a screen-reader-only "Open " ahead of it,
never an `aria-label` that leaves the visible text out (axe,
label-content-name-mismatch). Show the name, the state, one or two key facts
and the figure that needs attention; the rest is in the sheet the row opens.
Nodes, the realm page, Renewals, Telemetry and its largest flows all have
one, as do People (each row a link to the person), a person's nodes and
certificates, the Manage overview's cards and Activity. A list whose rows open
nothing (a realm's flows, Activity's lines) is plain items, not buttons; what a
line names (a person, a certificate) is the link or button in it. A table inside a scrolling box is `relative`, so a screen reader's
`sr-only` words stay in the box rather than widening the page.

## Protect

- Every Protect page says a node the same way: its state as the dot and the
  word (`StateMark`: Connected, Not heard from, Never reported, Blocked,
  Revoked), its credential as `CredentialMeter`, how it is reached, its owner
  with `OwnerEdit` where a manager may hand it on.
- A page's choices that a link can open are in the address: Nodes'
  `?filter=&owner=`, Telemetry's `?window=&top=`, and the realm scope's
  `?realm=` beside them (`useScopedParams`). Telemetry and Access read one
  realm: while the scope is every realm, Telemetry shows the guardian realm and
  Access the first sub-realm, and each says which in its line.
- The node sheet keeps its name and state in view and scrolls its tabs:
  Overview (facts, owner, now, compartments and networks, its client
  certificate), Telemetry, Flows and Access (an auditor's and up: block and
  the record of what was done to it), Renewals. The manifest and Revoke are in
  its footer.
- Access is one realm: an admin's compartments, each moved in place, and the
  grid of who reaches whom (two nodes exchange data when one carries every
  compartment the other does); the blocks in force; what was last served from
  here; the control record with its kinds and the API's CSV; and, with console
  control off, the credential to act from the CLI.

## Manage

- A person reads the same everywhere: their square of initials, their name
  (the username in mono under it), their state as the dot and the word
  (`PersonStateMark`: Active, Pending setup, Disabled), a lockout as its own
  dot and word with Unlock beside it, and their role in a word (Admin,
  Manager, Auditor, User, No role). Keycloak's role name is the select's value
  and the tip's, never the label.
- Every change an admin may make sits beside its value, in the People table
  and on the person's page alike, from one set of controls
  (`manage/person-controls.tsx`): the role in place, Disable or Enable beside
  the state, Unlock beside the lockout, and reset, sign out everywhere and
  delete in the row's menu or the person's Profile. Own and protected accounts
  show none of them; brokered mode keeps only disable and sign out on a
  federated account, and unlock on any.
- A person's nodes are those they own (the node's `owner`) and those they
  commissioned (`issuedBy`, their id or username), in service; a manager hands
  one on from there with `OwnerEdit`. Their certificates are those whose
  `issuedBy` names them; a client certificate whose name is a node's names
  the node.
- Choices a link opens are in the address: People's `?filter=&role=`,
  Certificates' `?status=&key=&authority=`, Activity's `?record=`.
- Activity is the accounts' and the certificates' logs as one, newest first.
  Two logs paged apart are merged only down to the oldest entry read of a log
  that has more, so nothing reads as missing between them; Read older asks
  each log for its next page. Each log's CSV is a link, the whole record.
- A person's page reads their recent sign-ins and Keycloak's changes from the
  newest page of each (the API filters neither by person), their account and
  certificate entries, and their nodes' commissioning and revocation, and
  shows the newest twelve; Activity has the rest.
- A table on an overview or a person's page keeps to four columns, so it needs
  no toolbar; one with more rows than a page gets the search, refresh and
  pager (rule 9).

## Audit

- Guardian is the tool, not the auditor. No page says a deployment, a
  framework or a requirement is compliant or met: the overview says guardian
  supplies evidence and certifies nothing; Controls says the catalogue is
  guardian's mapping, for the customer and their auditor to check, with its
  version. A requirement "passing" passes guardian's tests of its own records.
- Every status is the API's and reads as its dot and word (`Mark`): a test
  failing, needing attention or passing, since exactly when; a requirement's,
  the worst of its tests' or untested, as `GET /audit/catalogue` gives it; a
  pack building, complete or aborted; a request open, answered, accepted or
  rejected. Nothing is worked out in the browser that the API decides.
- Choices a link opens are in the address: Tests' `?status=&framework=&test=`,
  Controls' `?framework=&status=&control=`, Evidence's
  `?from=&to=&kind=&framework=` with the scope's `realm` (the period as the
  picker's days; the API's `to` is the instant after the last), Reviews'
  `?review=`.
- Every download is a link: an item (`evidenceHref`, for the period and realm
  on screen), a pack (`packHref`), a manifest and each signature, a review's
  CSV, an audit's item and pack. A pack's link followed, the list is read again
  a moment later and polled while one is building (`useFollowPack`, `usePacks`).
- An item's reach: a log, every record in the period; a snapshot, as at the
  download; the CBOM, the last 90 days observed; the endpoint tests, each one's
  latest probe; the access review, the latest one closed in the period.
- Access reviews say their separation of duties before anyone acts, exactly as
  the API enforces it: one's own row is shown as theirs, its pencil disabled
  with the API's words; the starter decides no admin's row, and closes only
  when no other admin is enabled now; every row some admin may decide is
  decided before the close, and one nobody may decide says so and stays
  undecided. A review closed by its starter, or with such a row, records that
  it had no independent reviewer, and its close says so first: with two
  admins, every review does. A decision changes nothing: People does that.
- The auditor workspace (Auditors, `/audit/audits`) reads only `useOperator`,
  never the fleet: an outside auditor (`guardian-external-auditor` alone) gets
  it as its whole console (`OutsideShell`: its audits and each one's page, any
  other address leading there). Its own auditors raise requests and accept or
  reject answers; managers answer, pointing at evidence; both comment; an admin
  opens audits and admits and removes members. A closed audit is read, not
  written: its writes stay, disabled with the reason.

## The realm scope

- One realm scope for every page, in the top bar beside the breadcrumb: "All
  realms", then each active realm with its range (`RealmScope place="header"`).
  On a phone it sits at the title's end of a page that reads a realm, pinned
  with the page's header (`PageHeader scope={<RealmScope place="page" />}`),
  named for a screen reader only; one select is drawn at a time. None with a
  single realm.
- It is shared state, an id in `useScopeStore` (`ALL_REALMS` for every realm),
  kept in step with the address: a `?realm=` arriving (a link, the palette, a
  reload, back) sets it; a page that reads a realm writes it into its address
  when the address names none (`useScopedParams`, through the page's own
  `href`), so a reload or a copied link keeps it; the top bar changes the
  address when it names a realm, the store when it does not.
- No page has a realm control of its own. A page that needs one realm keeps a
  default while the scope is every realm and says which in its line; a table's
  Clear filters leaves the scope.

## Discover's scope

Every Discover page reads the realm scope, over a window, a source and a
policy, all in the address, so a link from one page opens the next on the same
choice. Every realm is one read per realm, summed in the browser
(`useScopedInventory`); a pair's `key` then carries its realm. An export is a
link: one realm's CBOM and CSV, or, across every realm, the API's one CBOM and
a CSV per realm. A page with no control for a choice keeps the default (the
overview reads every source).

## Calm severity

- One scale within the theme: Critical, High, Medium, quantum-safe or healthy,
  neutral (`tone.ts`; rules.md, rule 3). The mark and the tint carry the
  level; the words stay the page's colour.
- A status badge is the soft style, `toneBadge[tone]` on `Badge
  variant="outline"`: the tint, a 6 px square mark (`before:`), the words in
  `text-foreground`. A risk tier is the same through `RiskBadge`; No
  cryptography has a dashed outline and no fill, Not assessed the muted fill.
  `softBadge` is the healthy one.
- A cryptographic class (Classical, Hybrid, Post-quantum) beside an algorithm is
  `ClassTag`: its mark (classical at High, hybrid and post-quantum safe) and its
  words in `text-foreground/60`, never a badge.
- A status mark's word (`Mark`, `TestStatusCell`, `Overdue`, `CertStatusMark`,
  `OutcomeMark`, `StateMark`, `Lockout`) is the page's colour; the dot says the
  level.
- A meter of time left keeps `toneForDays` and fills with the accent while
  healthy (`meterTone`), never the page's black.

## Page header

- `PageHeader` (or `StickyHeader` around a header of its own) stays pinned
  under the console's header (`top-14`) on the page's background, on a layer
  of its own (`will-change`, so its text renders one way); once the page has
  scrolled, a hairline and a soft shadow (a colour transition, none under
  reduced motion). A sentinel just below where the page starts and an
  IntersectionObserver say so, and only while the window has scrolled;
  nothing listens to the window's scroll.
- Its height is measured by a ResizeObserver into `--page-header`, which
  `dataPanel` and `filterRail` subtract, so a fitted table still fits.
- On a phone, once scrolled, the title shrinks to `text-xl` on the same line
  height and the description folds (`HeaderFold`, inert while folded), the
  room it took kept below the header so nothing beneath moves; the realm scope
  at the title's end and the actions, at the full width, stay.

## Printing

A page made to be printed (Discover's readiness summary) marks everything but
what prints `print:hidden`; the shell keeps itself off the page (the console
layout hides the sidebar, the header, the banners and the tab bar in print).
The print button calls the browser's own print, which needs no route.

## Motion

- `ConsoleMotion` wraps the console in `app/(console)/layout.tsx`.
- `Page` enters with `enter` (a fade and an 8 px rise). Siblings that arrive
  together take `stagger` on the parent and `staggerItem` on each: `FigureStrip`
  does, the realm cards do.
- What is chosen slides to the next choice with a shared layout: a
  `motion.span` with `layoutId` and `transition={slide}`, rendered in the
  chosen item only. `NavMark` (rail and sidebar), the tab bar's mark, `ActiveThumb`
  (filters, the sheet's tabs) and the palette's highlight are built so. The
  mark sits outside anything that clips (`overflow-hidden`), or it cannot
  travel; one `layoutId` per instance (`React.useId()`).
- Something that opens lifts 2 px under the pointer and settles when pressed:
  `lift`, as `LiftLink`.
- Rows the operator's own filter or page replaced fade in: `TableRows`.
- A section that opens or closes in place: `collapse`, inside
  `AnimatePresence initial={false}` (the bootstrap-admin banner); a pinned
  header's description folding on a phone takes its transition (`HeaderFold`).
- A meter fills once as its page arrives (`fill`, built into `Meter`); a later
  reading sets it without moving.
- Edits swap with `swap`; steps slide with `stepMotion`.
- Hover and focus colour, and a row's chevron nudging 2 px, are Tailwind
  `transition-*` like the primitives' own. Anything that enters, leaves,
  slides or changes size is motion.
- Under reduced motion every animation lands at once
  (`MotionGlobalConfig.skipAnimations`). The e2e suite runs that way, so its
  checks never see a half-faded screen.
- Never animate a row or figure because a poll changed it.

## Shell

- The console is four products on one guardian (Discover, Protect, Manage,
  Audit) with Overview, at `/overview`, as the suite's home. Every page lives
  under its product: `/protect/nodes`, `/manage/people`. A page that moves or
  is renamed leaves no redirect behind: guardian keeps no compatibility shims
  (the maintenance skill's rules.md); `/` and sign-in land on `/overview`.
- `useNavPages` is the one list of products and their pages. The rail, the
  sidebar, the tab bar, the jump palette and the breadcrumb all read it, so they
  agree on names, icons, counts and who sees what. A product the role may not
  use is absent: Discover, Manage and Audit need `g.can.audit`; Overview and
  Protect are every role's. Every product is whole: no page is a placeholder.
- An outside auditor's account (`guardian-external-auditor` and no role of the
  ladder) gets none of this shell: `consoleInit` marks its session
  `externalAuditor`, and the layout draws `OutsideShell` instead -- the logo,
  the breadcrumb and its own account menu over its audits, nothing that reads
  the fleet, and live, a ladder role granted redraws the whole console.
- The sidebar is `variant="inset"`: the page is a raised panel beside it. Its
  left edge is the rail: the logo (home), the products, then Stack &
  compliance, Settings and the account (`AccountMenu`) at its foot, each an
  icon with its name in a tooltip and for a screen reader. Beside the rail, the
  current product's name, what it is for, and its pages, its Overview first; on
  the suite's home, each product with its tagline. Collapsed, the rail alone.
  The current product and page wear `NavMark`, which slides; a page beneath
  another (a realm under Realms) marks its parent. Badges keep their meaning:
  expiring nodes on Nodes, refused renewals on Renewals (auditor and up).
- The header is sticky and translucent (`bg-background/80 backdrop-blur-md`),
  with a rule under it once the page scrolls (`useScroll`). It holds the
  breadcrumb (`Product / Page`, a realm beneath Realms, a person beneath
  People), the realm scope (`RealmScope`, from `md` up) and the jump
  palette's button; the theme and the role are in the account menu. The page's own header pins
  under it (Page header).
- `CommandPalette` lists the products, their pages, the realms, the nodes,
  the people and the audits (once something is typed; people and audits for an
  auditor and up) and the actions the role may take (Build evidence pack for an
  auditor and up; Start access review and Open an audit for an admin), from `useNavPages` and the console's data. A node
  opens its sheet where the operator is, a person their page; an action opens
  the flow its page opens. It calls no route of its own.
- The account menu leads to the operator's own page in Manage (Your page) for
  an auditor and up, whose people it may read: under the id the session
  carries (`session.subject`), so no page reads the people for it.
- On a phone the `TabBar` holds the products the role may use (Overview,
  Discover, Protect, Manage, Audit for an auditor and up; Overview and Protect
  for a user), each leading to its overview, where `ProductPages` lists the
  product's own pages with the sidebar's counts. Tapping the current product's
  tab goes back to that list. The header holds the logo, the breadcrumb, the
  palette and the account menu, which also holds Stack & compliance and
  Settings; the realm scope is in the page's header. The page ends `pb-24` clear of the tab bar. The node
  sheet comes from the bottom (`side="bottom"`, `top-10`, a grab mark).
