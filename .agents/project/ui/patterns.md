# Patterns

The composites every page shares. Each lives once in `app/components/console/`
and is reused; none touches `components/ui/`. Read the file before using it:
the code is the reference, and this page says when to reach for which.

| Need | Use | File |
| --- | --- | --- |
| A page's title, one line, actions, its why, pinned as the page scrolls | `Page`, `PageHeader` (`info` prop; `status`, a record's dot and word beside its title, outside the heading: an audit's; `below`, the page's own tabs, pinned with it); a header of its own, `StickyHeader` with `HeaderFold` (a realm's page) | `primitives.tsx` |
| Helper text on demand | `InfoTip`; a field's label with its tip, `LabelWithInfo` | `info-tip.tsx` |
| Edit a value where it shows | `InlineEdit`, or `EditButton` + `EditForm` + `useEditing` | `inline-edit.tsx` |
| A flow in steps | `StepsForm` + `StepsReview` + `useSteps`, in a `DialogContent` with `stepsDialog`; `submitHref` when the last action is a link the browser follows (a pack); the labelled step header is `StepsHeader` | `steps.tsx` |
| A field with its hint, and the problem with it said under it | `FormField` (label, tip, hint, `problem`, `after`; the input gets `aria-invalid` and `aria-describedby`), `ProblemText` (a problem in words, the mark first), `FieldProblem` + `problemOf` | `form-field.tsx` |
| What a destructive confirmation does, in order | `ConsequenceList` (Now, a date, Kept, Undo) | `consequence-list.tsx` |
| What ends a record, as the last section of its page | `EndSection` (its consequence, the destructive button, disabled with its `reason` beside it); several actions on one record (a person's account), `items` (`EndItem`: its line and its button, the ones that cut something off last) | `end-section.tsx` |
| A secret handed over once: a temporary password, a key made here | `ShownOnce` (the warning on the medium tint, then the `secret` with Copy, or the `action` that saves it), `SHOWN_ONCE` | `shown-once.tsx` |
| A chain of trust read down from its root: a certificate's chain, an authority's hierarchy | `TrustChain` (`ChainLink`: role, name, key and class, how it was signed, a line, a note at its top end; `end` a last box such as what it issued) | `trust-chain.tsx` |
| A table narrowed by several things at once | `Facets` (`Facet`: a titled group of boxes, each its count and what it carries, `after`), `FilterChip`, `FiltersButton`, `FilterSheet`; `filterRail` for the column | `facets.tsx`, `primitives.tsx` |
| A part of a sheet's tab | `SheetSection` (small heading over a rule, its meta, tip and action) | `primitives.tsx` |
| Rows that are a tree (realms, a chain of authorities) | `treeRows` (order and lines), `TreeCell` (the first cell, indented, its lines drawn), `treeIndent` (a phone's indented list) | `tree-table.tsx` |
| A fitted table page's figures in one short strip, and a day by hour | `CompactStrip` (`CompactFigure`: label, figure, mark, note or action), `HourBars` (a bar an hour, parts stacked, legend and ticks) | `compact-strip.tsx` |
| Where nodes sit and who reaches whom, edited in place with a preview | `ReachGrid` (a row a node, its compartments moved in place, a cell a pair; the typed set previewed before Move), `exchange` | `reach-grid.tsx` |
| One choice among a few cards | `ChoiceList` | `choice-list.tsx` |
| The bar over a big table | `DataToolbar`, `TableSearch`, `TableRefresh`, `NoMatch` (the page's sentence, what narrowed it as `detail`, Clear filters; a panel's empty list too), `narrowedBy` | `data-toolbar.tsx` |
| The shared states, one pattern per job | `EmptyState` (none yet: the mark on the muted square, the title and its tip, the line that fills it, its action and a note; `heading` where it stands for a page), `emptyCard`, `RoleRequired` (Auditor role required), `ReadError` (a read that failed, in its panel: what, the API's words, Retry and the status), `retryAll`, `Banner` (a deployment-wide condition under the page's header), `BannerSlot` | `states.tsx` |
| Pages of rows | `usePager`, `DataPager` | `data-pager.tsx` |
| A log read a page at a time, while it has more | `LoadOlder` (`framed` under a card's table; `what` the entries it names) | `primitives.tsx` |
| Refreshing what a table reads | `useRefresh`, or one built on it: `useRefreshFleet`, `useRefreshTelemetry`, `useRefreshManageRecords` (`use-console.ts`), `useRefreshRenewalRecord`, `useRefreshAccounts`, `useRefreshCertificates`, `useRefreshControl`, `useRefreshNodeFlows`, `useRefreshRealmFlows`, `useRefreshInventories`, `useRefreshInventoryMachines`, `useRefreshAuditTests`, `useRefreshCatalogue`, `useRefreshPacks`, `useRefreshReviews`, `useRefreshAudits` | `hooks/` |
| A node row on a phone | `NodeListItem` (its name and days, its state's dot and word with its realm and meter, its observer and address) | `node-list.tsx` |
| A node as Protect says it: its state, how it is reached, its credential, its observer, its owner, why it needs someone | `machineState` + `StateMark` (the dot and the word), `reachedText`, `REACH_WORD`, `REACH_SAID`, `CredentialMeter` (the meter in its level, the days in the page's colour), `observerOf`, `ownerName`, `careOf`; links to Nodes with its filter, realm and owner, `machinesHref`, and to a realm, `realmHref` | `protect/vocabulary.tsx` |
| A node's facts that change, in its sheet | `PlacementRows` (owner, compartments, networks), `NodeAccess`, `ControlRow` (a fact's row: name and tip, value and pencil) | `node-controls.tsx` |
| How a control order went | `ControlOutcome` (Done, Refused, Failed as the dot and the word), `ACTION`, `detailOf`; a realm's blocks, `BlocksCard` (`title`) | `realm-control.tsx` |
| Who answers for a node, edited in place | `OwnerEdit` (a manager's pencil, an enabled person, Hand over); the people the role may read, `usePeople` | `protect/owner.tsx` |
| Where a node sits, moved in place | `CompartmentsEdit` (the sheet's row, each node on Access) | `node-controls.tsx` |
| A person as Manage says them: their one state, their role in a word, their square, their page; what they own, commissioned and issued; what an admin may change on them | the account state mark: `accountState`, `ACCOUNT_STATE`, `ACCOUNT_STATES`, `personState` + `PersonStateMark` (Active, Pending setup, Locked out, Disabled); `roleWord`, `roleSaid`, `ROLE_WHAT`, `Initials`, `personHref`, `ownedBy`, `commissionedBy`, `issuedBy`, `changeable`, `peopleHref` | `manage/vocabulary.tsx` |
| What an admin changes on a person, beside the value | `RoleEdit` (the role in place; `explain` says what the role may do, and what removing it takes away), `EnableButton` (Disable or Enable beside the state; `quiet` in a row), `UnlockButton` (beside Locked out), `Lockout` (the High mark, the word and Unlock), `AccountActions` (the row's menu), `useSignOutEverywhere` | `manage/person-controls.tsx` |
| Manage's record, said one way: accounts, certificates, control, sign-ins, Keycloak, a person's nodes | `accountEntry`, `pkiEntry`, `controlEntry`, `signInEntry`, `keycloakEntry`, `machineEntries`, `newestFirst`; `ActivityTable` (the record as a table, the list on a phone; `wide` with who and where from as columns), `ActivityList`, `OutcomeMark`, `RecordBadge`, `Actor`, `entryMeta`; the lookups, `useActivityContext` | `manage/activity.tsx` |
| Issue certificate and New authority, by role, disabled with the reason | `IssueCertificateButton`, `NewAuthorityButton`, `useCertBlock` | `certificates/actions.tsx` |
| A certificate's time left, as a credential's reads | `CertExpiry` (the meter and the days, days ago once expired; `date` the day it ends under them), `certDays`; the Certificates page with its filters, `certificatesHref`, and its line, `certificatesSummary`; a served endpoint's status on TLS endpoints, `endpointsHref` | `certificates/vocabulary.tsx`, `certificates/certificates-tab.tsx` |
| A certificate authority as a card | `AuthorityCard` (its class, its files, what it is for and its default validity in place, its hierarchy as a `TrustChain` down to what it issued, its revocation list with Publish), `AuthorityCards` | `certificates/authority-card.tsx` |
| A product's or a page's posture: figure tiles side by side, their lines aligned | `TileStrip` with `Tile` (area · label, or the area alone as its name; the label's `info`; a link, a file's link (`download`) or a toggle; the figure and its context, the bar or a `picture` such as a sparkline or a line of its own, the counts, each with or without a mark, and a `foot` under them); five to a row, `narrow`; more, each its least width from `md` up, `min` (six frameworks: "11rem"); a tile's counts alone, `TileCounts` | `figure-tiles.tsx` |
| What needs someone, grouped by severity | `AttentionList` with `AttentionItem` (level, area, title, line, time left, one action or none); one kind of thing with a column of its own (a node's credential), `column` + `aside`; columns of its own (an account's role and last sign-in), `columns` + `cells`; groups other than the levels (expired, within 30 days, classical key; a test failing, needing attention), `bands`, each with its word for many in the header's badge (`many`); a title that opens the item, `open`; a link at the header's end, `action`; Network's, `NodesNeedingAttention` | `attention-list.tsx`, `protect/overview-panels.tsx` |
| Files to hand over, by scope, in one matrix | `ExportMatrix` (`ExportFormat` once over the rows, `ExportRow` with its figures and an `ExportFile` per column) | `export-matrix.tsx` |
| A finding's verdict, first in its sheet | `FindingCallout` (the level's tint, the verdict in bold, what it means after it) | `finding-callout.tsx` |
| Views of one page, or of a sheet | `UnderlineTabs` (each with its count; `end` holds the page's scope-like choices; `panels` and `activeRef` make it the sheet's tabs with their panels; `frame` wraps its row where the panels follow, as Settings' pinned header does) | `primitives.tsx` |
| A level beside a figure or a value | `ToneMark` (what `tone` draws in `KeyFigure`, `FigureList`, `BarList`'s `figureTone` and a `Fact`) | `primitives.tsx` |
| The overlay's last hour, a realm's or every realm's | `HourCard` (`href` to Telemetry) with `useRealmHour` or `useRealmHours`; a figure's line, `Sparkline` | `protect/overview-panels.tsx`, `hooks/use-telemetry.ts` |
| Realms and their nodes, in three dimensions, with their list behind List view | `NetworkMap` (the view across the content, its header's Realms or Nodes, List view and `ViewButtons`; the list over the view's side, headed by how its nodes are reached), `RealmBox` (the name leads to the realm, a row per node opens it and lifts it in the view, a sub-realm's delegation as a meter); the view, `NetworkView` with `useNetworkView` and `FoldSwitch`, drawn by `NetworkScene` from `networkLayout`'s model (Network view) | `protect/overview-panels.tsx`, `protect/network-view.tsx`, `protect/network-scene.tsx`, `protect/network-layout.ts` |
| A summary's figures inside a card: its headline, its small figures, a mix | `KeyFigure` (`size="lg"` a card's headline; no `label` when its note says what it is), `FigureList`, `MixBar` (parts in tones, words in `label`) and `MixLegend` (each part's dot, name and count) | `primitives.tsx` |
| How a whole splits by one thing: who must change, each protocol, each key | `BarList` (a name, a meter named for it, a figure; the name may be a link) | `primitives.tsx` |
| A record read line by line: a handshake's facts | `FactList ruled` | `primitives.tsx` |
| A link in running text or a panel header ("All nodes") | `linkText` (`text-sm`; a call site adds its weight or size with `cn`) | `primitives.tsx` |
| A natively disabled button the role may use but the state forbids, its reason in a tooltip | `Blocked` (`reason`; wraps the child in a `<span tabIndex={reason ? 0 : undefined} className="inline-flex *:grow outline-none focus-visible:ring-3 focus-visible:ring-ring/50">` so natively disabled controls stay focusable and stretch to fill the wrapper width). For `focusableWhenDisabled` buttons, render `<Tooltip disabled={!reason}><TooltipTrigger render={<Button ... focusableWhenDisabled />} />{reason ? <TooltipContent>{reason}</TooltipContent> : null}</Tooltip>` directly for a single Tab stop | `primitives.tsx` |
| A count and its noun ("3 nodes"); a route segment as an id | `plural`, `decodeSegment` | `lib/guardian/format.ts` |
| What a dialog showed, kept while it closes and forgotten after; one that hands something over once (a key, a credential) | `useLatest` (its `forget` from `onOpenChangeComplete`), `useOnce` (`hold`, `done`, `dialog`) | `hooks/use-latest.ts` |
| A card's or sheet's facts | `FactGrid` (name over value; `wide` a row, `two` two columns); `FactList` for a narrow column; `FactFlow` in a narrow card, names over values that wrap rather than sit in a fixed grid (`stack` one under another, `mono` per fact) | `primitives.tsx` |
| Copy a command, digest or pin from beside it | `CopyButton` (ghost icon, tick when done, toast when the browser refuses) | `copy-button.tsx` |
| Save a file the console made itself: a manifest, a key, a table's export (one the API serves is a link) | `saveFile`; a table's rows as CSV, `downloadCsv` | `save-file.ts`, `csv.ts` |
| A filter across a phone's width | `Segmented listClassName="max-sm:w-full"` | `primitives.tsx` |
| A PQC risk tier | `RiskBadge` (the soft badge of its tier, `riskBadge` in `tone.ts`; `short` where a column or filter already says "risk"); its words, `RISK_LABEL` | `inventory/vocabulary.tsx` |
| Who must change, a key exchange and its class, a protocol group | `WHO_LABEL`, `WhoMustChange`, `KeyExchange` (`stack` in a table's cell), `protocolGroup` | `inventory/vocabulary.tsx`, `inventory/connections.tsx` |
| An algorithm and its class (classical, hybrid, post-quantum) | `ClassMark` (the class's mark and words, never a badge), `Algorithm` (the name in mono with its `ClassMark`; `stack` under it, `lead` before the mark: "TLS 1.2 ·"), `CLASS_WORD`, `safeClass` | `class-mark.tsx` |
| The migration plan, worked out by the API (`GET /realms/:id/inventory/plan`) | `useScopedPlan` (each realm's in the plan's order; a pair's step from `stepByPair`); its words, `PHASES` (exposed now, then harvest now, decrypt later), `targetOf`, `changeWords` | `hooks/use-inventory.ts`, `discover/plan.ts` |
| A TLS endpoint's status, and the table of them | `endpointStatus` (the dot, the word and why), `authClass`, `byStatus`, `EndpointTable` | `discover/endpoints.tsx` |
| This guardian's realm credential; the services behind it | `CredentialCard` (Protect and the Overview); `useHealthServices` (each service's status, latency and check, Stack & compliance's table), `PlatformCard` (the Overview) | `protect/overview-panels.tsx` |
| The realm a page reads | `useScopedParams` (the page's choices in the address, the realm the top bar's scope), `RealmScope` (the top bar's select; on a phone, `PageHeader`'s `scope`, a button opening the scope sheet), `useRealmScopeSync`, `useRealmChoice` (choose it as the top bar does); the scope, `useScopeStore` | `realm-scope.tsx`, `stores/scope.ts` |
| What a Discover page reads: the window, where seen, the policy | `useAddressParams` (the choices in the address), `PolicyChoice`, `WindowChoice`, `SourceChoice` (`wide` in a sheet), `ExportMenu`; on a phone all of them with the realm, `ScopeSheet`; the data, `useScopedInventory` | `discover/scope.tsx`, `hooks/use-inventory.ts` |
| A page a role may not read | `NeedsAuditor` (its header, and why not) | `discover/scope.tsx` |
| A document to read whole and print: the readiness report | `ReportDocument` (the API's report laid out, `scopeName`, `shortId`), `FindingsSummary`, `FindingDetails`, `SeverityBadge`, `dueWords`, `whoWords`, `stepAction`, `ScrollBox` (a wide table's own focusable scroll); in print `PrintFrame` (the marking on every page), `PrintStyles` (`@page`: the short id and Page X of Y), `usePrintLight`, `cssString` | `discover/report/` |
| The dates a deployment is measured against | `Deadlines` (`list` in a narrow column), `DeadlineLine` (`today` its present's words), from the plan's or the report's `deadlines`; a day's quantum-safe share, `TrendChart` | `inventory/charts.tsx` |
| A table's rows, faded in on a filter or page | `TableRows animateKey` | `primitives.tsx` |
| The marker of a chosen tab or filter | `ActiveThumb` + `thumbTrigger` (built into `Segmented`) | `primitives.tsx` |
| A good-news mark or a role | `Badge variant="secondary" className={softBadge}` (`toneBadge.ok`) | `primitives.tsx` |
| A status badge, by its level | `Badge variant="outline" className={toneBadge[tone]}` | `lib/guardian/tone.ts` |
| A meter of time left: a credential, a certificate, a delegation | `Meter tone={meterTone(tone)}` (healthy is the accent); what a person renews (a certificate, the realm credential), `timeLeftTone` and its badge's words, `timeLeftWord` | `primitives.tsx`, `lib/guardian/tone.ts` |
| A theme colour on a canvas, which takes numbers rather than a class (the sign-in mark, the network view) | `themeRgb` (a theme variable as RGB, read off the element the canvas sits in), `toneRgb` (a tone as its `toneFill` or `toneText` class shows it, over a surface), `surfaceRgb` (what shows behind an element), `mixRgb` | `lib/guardian/canvas-colour.ts` |
| A part whose read is in flight | `Loading` in the shape of what is coming (`shape`: `lines`, a table's `rows`, a strip's `figures`, a sheet's `facts`); the whole console, `ConsoleGate`'s skeleton | `primitives.tsx`, `console-gate.tsx` |
| Jump to a page, realm, node or action | `CommandPalette`, in the header (⌘K, Ctrl+K) | `command-palette.tsx` |
| Settings' sections, and a link to one | `SettingsView`'s tabs in its pinned header (`?section=`), `settingsHref` | `views/settings.tsx` |
| The products and their pages, for the rail, the sidebar, the tab bar, the palette and the breadcrumb | `useNavPages`: `products` (by role), `deployment`, `locate(path)`, `name(path)` | `components/nav-pages.tsx` |
| A phone's way between products | `TabBar` | `components/tab-bar.tsx` |
| A phone's way to a product's own pages | `ProductPages`, at the top of the product's overview | `components/product-pages.tsx` |
| The current product on the rail, the current page in the sidebar | `NavMark` (its `layoutId`: one per rail) + `navButton`; `ProductNav`, `HomeNav` | `components/nav-main.tsx`, `components/app-sidebar.tsx` |
| The account: who, role, idle, theme, sign out | `AccountMenu place="rail"` (wide) or `place="header"` (phone, with Stack & compliance and Settings) | `components/nav-user.tsx` |
| Audit's words: a status as its dot and word (`Mark`) for a test (`testSaid`), a requirement (`CONTROL_SAID`), a pack, a request, a gap, a review (`reviewSaid`), an audit (`auditSaid`); a decision; a framework's short name; a signing key's family and class (`SIGNING_KEY`); how far an item reaches; a period, and its days again (`periodDays`); what a pack holds; what a test or item bears on; Audit's links with their address choices | `Mark`, `testSaid`, `testOrder`, `CONTROL_SAID`, `COVERAGE_WORD`, `PACK_SAID`, `REQUEST_SAID`, `GAP_SAID`, `reviewSaid`, `auditSaid`, `SIGNING_KEY`, `DECISION_WORD`, `frameworkWord`, `reachOf` + `REACH_WORD`, `periodWords`, `periodDays`, `dayStart`/`dayAfter`, `packItems`, `requirementsOf`/`requirementsFor`, `testsHref`, `controlsHref`, `evidencePageHref`, `reviewsHref`, `auditHref` | `audit/vocabulary.tsx` |
| What changes on a test, beside its value | `TestOwnerEdit`, `TestDeadlineEdit` (admin, in place; `stack` puts Overdue under it in a column), `Overdue`, `RunTestsButton` (manager); when the tests last ran, `lastRun` | `audit/test-controls.tsx` |
| A record's status changes, newest first: from what, to what, when, and what it stood at | `StatusHistory` (`StatusChange`: its day, the status left muted and the one reached, or where the record starts, "First run"; its figure) | `status-history.tsx` |
| A conversation on a record, in the order it happened, and what it waits on next | `Thread` (`ThreadEntry`: what it was, by whom and when, its words -- a comment on the muted surface, an answer in the page's own with what it points at --, a decision's mark; `pending`, a dashed square and a line) | `thread.tsx` |
| A test, a requirement, opened from its row | `TestSheet`, `ControlSheet` (each in the address: `?test=`, `?control=`) | `audit/test-sheet.tsx`, `audit/control-sheet.tsx` |
| A signed pack in steps, and rotating its keys | `EvidencePackDialog` (the `evidence-pack` overlay, opened on frameworks, a period and realms: a page's choices, or an aborted pack's, built again), `RotateKeysDialog` (its `ConsequenceList`) | `audit/pack-dialog.tsx` |
| An access review's separation of duties, said before anyone acts | `refusalToDecide`, `decidable`, `closing`, `useAdminsNow` (the enabled admins now, as the API counts them); `DecisionEdit` (in place, a refused pencil disabled with the API's words), `StartReviewDialog`, `CloseReviewDialog` | `audit/review-controls.tsx` |
| The auditor workspace | `NewAuditDialog`, `AuditMembers` (removing one confirmed with a `ConsequenceList`), `RequestItem` (its activity a `Thread`), `RaiseRequestDialog`, `AuditEvidence`, `CloseAudit` (an admin's `EndSection`, its confirm a `ConsequenceList`), `auditorOf`, `closedReason` | `audit/workspace.tsx` |
| Who the operator is, without reading the fleet | `useOperator` (role, `can`, `externalAuditor`, `flash`) | `hooks/use-console.ts` |
| An outside auditor's whole console | `OutsideShell` | `components/outside-shell.tsx` |
| Motion | `enter`, `stagger`/`staggerItem`, `slide`, `rowsIn`, `collapse`, `fill`, `swap`, `stepMotion`, `ConsoleMotion` | `motion.tsx` |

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
- A natively disabled button's reason is `Blocked`: a `Tooltip` on a focusable wrapper
  `span` (`tabIndex={reason ? 0 : undefined}`; `views/realms.tsx`, New sub-realm), never a
  `title`. A `focusableWhenDisabled` button uses `<Tooltip disabled={!reason}><TooltipTrigger render={<Button ... focusableWhenDisabled />} />{reason ? <TooltipContent>{reason}</TooltipContent> : null}</Tooltip>` directly so keyboard navigation hits a single Tab stop.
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
dialog body: the title and one line, the labelled step header (`StepsHeader`:
"Step 2 of 4 · Identity" in words, announced as it changes, over a bar a step
that fills as the flow moves, each step's number and name under its bar on a
wide screen, done ones leading back), the step sliding in, and Cancel, Back
and Next, or the action on the last step. It is one `form`: Enter is Next, and
on the last step it is the action. Pass `check(at)` for each step's rules and
`blocked` for a state that stops the whole flow (said at the top on the
critical tint). `StepsReview` is the last step: every choice with a Change back
to its step ("Change name" for a screen reader), and what to know before acting
as its children.

- **A field's problem is said under that field.** `check` returns a
  `FieldProblem` (`{ field, message }`, the field its input's id); the dialog
  holds it (`setProblem`) and draws each field as a `FormField` with
  `problem={problemOf(problem, id)}`: the input marked `aria-invalid` and
  described by its hint and its problem, the problem as `ProblemText` (the
  critical mark, the words in the page's colour). Typing clears it. A problem
  no field owns (the API's refusal) is the step's, under it. A re-check on the
  last step goes back to the field's step with its problem.
- What a value gives as it is typed (a range's addresses, what it overlaps)
  sits under the field's hint, `FormField`'s `after`. The worked examples:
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
- `DataPager` offers the first page, the last and the ones beside the current
  one, with a gap where pages are skipped (`pageSlots`), never a button per
  page past seven pages. Past seven it is always seven places, each as wide
  as the last page's number, so no place moves as the page turns and Previous
  and Next stay under the pointer: five in a row at either end
  (`1 2 3 4 5 … 100`), the current between its neighbours in the middle
  (`1 … 60 61 62 … 100`). Below `md` it is "Page 3 of 40", said whole as it
  changes, between two 44 px buttons on a row of their own. A page's button
  is named "Page N". Its `note` is what else the table would say of its count
  (the inventory's "1234 seen, the 1000 most at risk listed"). What does not
  fit its bar goes on to a line of its own at the right, the page size before
  the pages: nothing in it is held together that a narrow card would cut off.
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
  takes facets beside it: a titled group per filter, a row per choice of its
  box, the level's mark where the choice is a level (a risk tier), its words and
  what choosing it would leave; never a badge. Each active facet is a chip in
  the toolbar with a button that removes it, and Clear filters clears them all.
  The facets are `facets.tsx` (`Facets`, `FilterChip`, `FiltersButton`,
  `FilterSheet`): the inventory's connections and Manage's Activity use them.
  Below `lg` the facets open in a sheet from a Filters button in the toolbar
  (from the bottom on a phone, the side on a tablet), Clear filters at its top
  and the rows they leave at its foot ("Show 15 connections"), which closes it.
  Every facet sits in the address, as a comma-separated list.
- **A table panel fits the window** from `md` up (`dataPanel` on the card,
  `dataPanelBody` on what holds the table between the toolbar and the pager),
  under the pinned page header, whose height `StickyHeader` keeps in
  `--page-header`: the toolbar, the column header row and the pager stay in
  place while rows scroll inside, and a facet column beside it (`filterRail`)
  scrolls on its own, never stretching the panel or the page. Where the panel
  sits straight under the header, in a window tall enough for the panel's
  least height (`min-h-70`), the page itself does not scroll (Inventory,
  Nodes, Activity); where something sits between them the page scrolls by
  that much (Controls' summary, a `CompactStrip`, a deployment banner, which
  no budget counts). So what sits over the panel is in the header that is
  measured wherever it can be: a page's tabs are `PageHeader`'s `below`,
  never a row under it.
  A table too wide for its panel scrolls sideways inside it, never the page:
  the inventory's connections table is at least 1024 px (`min-w-256`), so a
  service's name breaks only at its dots, and it fits its panel from a
  1920 px window.
  Nothing between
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
- The node sheet keeps its name, its state (and why it says nothing) and its
  credential's level in view, and scrolls its underline tabs: Overview (its
  credential first, then owner and placement with their pencils, the details
  set at commissioning, its client certificate), Telemetry (now, as a designed
  state when it has not answered, then history), Flows and Access (an
  auditor's and up: block and the record of what was done to it), Renewals
  (with the node's CSV). Revoke node and the manifest are in its footer.
- Network's overview opens with the Secure network: the
  network map (always labelling nodes with their real hostnames, never finding
  counts), the content's width and 720 px tall from the card's `@4xl`
  (Network view), a `TileStrip` (fleet, node credentials, renewals for an
  auditor and up, traffic now), the nodes needing attention beside the realm
  credential, and the last hour beside the latest control activity. AI agent
  deployment guides live under Discovery (`/discover/agent`) and Defence
  (`/defence/agent`). A node with an open or acknowledged finding is in Nodes
  needing attention once, at the worse of its own level and its finding's. A
  user sees the Secure network alone; an auditor has no Network. What runs the
  fleet (conflux, in-band telemetry, the store, health) is on Stack &
  compliance, one link away.
- The Agent page (`/defence/agent`) is an admin's or manager's own agent:
  Findings (figures, findings per day in the reader's days, open findings by
  category, the list filtered by the API, the realm scope choosing them),
  Runs and Setup, the scope on every tab as the top bar's is (Runs and Setup
  are the agent's whatever the realm). A finding's sheet decides
  it for an operator of its realm (disabled, with who may, for one who only
  views it); a suggested block, revoke or unblock opens the console's own
  dialog, said as taken where the fleet shows it so. Setup leaves out a switch
  the role may not turn on while it is off, changes the agent's realms in
  place, and says how a disabled or expired account works again (an expired
  one is renewed from there).
- Realms is a tree table (`TreeCell`) beside the delegation chain; a realm's
  page is its tiles, its nodes, its facts and compartments, its recent
  renewals, its blocks and latest control activity, and archiving as an
  `EndSection`, disabled while it has active nodes ("Revoke its 6 active nodes
  first.", as the API refuses it).
- Telemetry has one window in its header (15 min, 1 h, 24 h, `?window=`): each
  node's connections over it as a line in the readings (the realm's series,
  one read for every row, polled by the table), and the largest flows over it,
  each with its share of the largest.
- Access is one realm: its tiles, then an admin's `ReachGrid` (each node's
  compartments moved in place, the grid previewing the move before it is
  sent); the blocks in force; what was last served from here; the control
  record with its kinds and the API's CSV; and, with console control off,
  Issue control credential in the header.
- Renewals is a fitted table page under a `CompactStrip` (renewed, refused with
  Show refused, the latest refusal, `HourBars`); a refused row carries a light
  critical tint, its mark and its word.

## Network view

Network's network map draws the realm tree on an endless grid floor with
plain three.js (`protect/network-scene.tsx`), loaded with `next/dynamic` once a
WebGL2 probe has answered (its context let go at once), so three is a chunk
only the overview fetches. It is dark in both console themes: the view sits in
a `.dark` box and reads its colours there.

- The model (`network-layout.ts`) is pure, and puts everything on whole grid
  cells: each realm a square zone, laid as a tidy tree with the guardian realm
  at the back and each level in front of the one before, sized to hold all its
  nodes (there is no limit), its nodes a cell each with an empty cell between,
  ordered by name and filled shell by shell (`slot`), so commissioning or
  revoking a node moves only those named after it, each by one slot; a zone
  grows only when its square is full, and the other zones may then shift.
  Each delegation runs along grid lines through no other realm's zone
  (one turn, or two where one would cross); a flow runs from one block's
  middle to the other's, drawn as an arc (`arc`).
  Revoked nodes are counted on their realm's card, not drawn. A realm may be
  folded into one tower in its middle cell, a storey a node; its zone keeps
  its cells.
- Each realm has its own colour, `realmHue` (golden-angle steps in the order
  realms were made, archived ones included, so a new or archived realm moves
  no other's colour, and never the critical red or the online cyan), as
  `realmCss` over `--sidebar-primary`, read into the canvas with `cssRgb`. A
  node is its light (`nodeLight`, the worst that holds of blocked, expired,
  not reporting, a credential within 7 days and online, which `LIGHTS` lists
  calmest first; `LIGHT_TONE` through `tone.ts`; a node with telemetry off is
  unlit but not missed, its tag and its tower's never "silent"), and a
  realm's light is its worst node's (`Zone.light`, a node with telemetry off
  counting only its credential); a genesis node
  is a stepped tower whose beacon (a beam and a turning halo) is lit while it
  reports; a delegation's line is its realm's colour, or its meter's when it
  needs someone; for an auditor and up, the last hour's flows are light trails
  arcing from one block's top to the other's, never along the floor, in the
  colour of the realm that counted them (`useAllRealmFlows`, never
  polled; a pair both ends report is as large as the larger report), each
  realm's six largest moving, thicker from 10 MB, and the rest faint. A trail
  moves from the node that opened its flows to the one serving them (the realm
  read's `client`), both ways where each opened one; one whose opener no report
  names is drawn faint and still, claiming no direction.
- Everything is said in words on the map, with no legend: each realm's card
  beside its zone (name, range, how many online, how many revoked), opening to
  list its nodes with their states and credentials while the pointer is on
  it, its zone or a block of it, and flying in to its realm when clicked; a
  tag over every node, its words where it needs someone ("expired", "5 d
  left", "silent · 3 d left") and its name where it does not, over its
  block, or beside it or on the floor in front of it where the blocks behind
  fill the room, and never over another block, so each block can still be
  pointed at; each delegation's days on its line; a tooltip on hover. A
  level on the map is a `ToneMark` beside words in the page's colour, as
  everywhere else. Cards, tags and days are laid so that none covers another,
  cards off every zone where there is room (over one where there is not) and
  joined to their zone by a leader line; a label with no room at all is not
  shown. A realm's name and range also lie on the floor just outside its
  zone's front edge, on a strip of the floor's colour so no line runs through
  them, and no label covers them. They are laid again only when the view moves or what lies over it
  changes.
- The camera never turns: a fixed isometric look-down. Drag pans, the wheel or
  a pinch zooms about the pointer, W A S D and the arrows pan, + and − zoom;
  a click on a zone (or on it in the minimap) flies in to the realm, eased,
  and Esc, the open floor or Reset view flies back out; the keys need the
  canvas focused, which shows a ring. Panning the realm out of view, or
  zooming out to under half its framing, leaves it; a resize or a new model
  frames the camera anew while it is where it last flew. Only the main button
  clicks. On a phone one finger scrolls the page and two pan and pinch.
- A click on a block or its row selects its node: its own block is lit
  brighter, wider glowing edges and stronger faces, with nothing added round
  it on the floor; the
  camera flies to its realm (showing its nodes first if it was folded) and its
  tag opens, there beside its block (at the map's foot on a phone), into its
  panel: state, credential and its last day, renewed, address, AnchorID,
  owner, path, when it last reported and its uptime, its connections and
  peers now, and, where its realm's flows were read, its last hour's peers
  ("Not read" where they were not), with Open node. The panel is always
  shown: beside its block level with its top, or above or below it, clear of
  its block and the realms' names, the other labels keeping off it; where none is
  free it may lie over a realm's name, and failing that it is moved into the
  view on the side with room, out from under the list, the minimap and a
  pinned card where one of its places allows, and over its own block only
  where the view holds no place clear of it. A tag is part of the map under the pointer: a click
  on it selects its node, hovering it is hovering its block, a drag from it
  pans and the wheel over it zooms, as over any label on the map but a
  card's open list and a phone's chips and foot, which scroll; the tags are
  for the pointer, the list the way in by keyboard. Flying out or to another realm, or folding its
  realm, lets the node go, and showing its nodes again does not bring it back.
  Realms or Nodes in the header folds or shows every realm, and neither is
  chosen while some are folded and some not; − or + on a card that one; a
  click on a tower shows its nodes.
- On a phone (`useIsMobile`) the map opens flown in to the realm that most
  needs someone, a row of realm chips over its top flies between realms, and
  the realm's card with a row a finger can tap per node, or the selected
  node's inspector, fills its foot, which over the whole network lists the
  realms to fly to; no card stands beside a zone and there is no minimap. A
  tap on a block inspects its node. Its buttons are a finger's size.
- It moves all the time, reduced motion or not, because its motion is what it
  says (rules.md, rule 4): pulses from the nodes that report, trails along the
  delegations and flows, an expiring node's edges blinking, the beacons. It
  stops drawing only while nobody can see it (scrolled away, the tab hidden),
  and keeps its labels placed even then.
- The realm list is the keyboard and screen-reader path, behind List view over
  the view's side (there while the scene loads), headed by how the nodes are
  reached: a row under the
  pointer or in focus lifts its node with its tooltip, and opens its sheet.
  The canvas is `role="img"` with a summary; its labels, cards, inspector and
  tooltip are the page's own text over it.
- Without WebGL2, or once the browser takes the context away, the map is the
  list alone, its realms in a grid, with no console error. Leaving the page
  disposes everything and releases the context. The card carries
  `data-state` (`loading`, `ready`, `fallback`), `data-nodes`, `data-flows`,
  `data-online`, `data-camera`, `data-flight` (`flying` or `still`),
  `data-floor` (written by the scene itself, since it changes with every frame
  of a pan), `data-motion`, `data-focus`, `data-lit` and `data-selected`: the
  e2e suite checks the picture through them and the labels' own attributes,
  and masks the canvas in screenshots.

## Manage

- A person reads the same everywhere: their square of initials, their name
  (the username in mono under it), their one state as the dot and the word
  (the account state mark, `PersonStateMark` of `accountState`: Active,
  Pending setup at Medium, Locked out at High, Disabled muted; a lockout
  outranks setup still to finish, and a disabled account reads Disabled
  whatever else holds), and their role in a word (Admin, Manager, Auditor,
  User, No role). Keycloak's role name is the select's value and the tip's,
  never the label.
- Every change an admin may make sits beside its value, in the People table
  and on the person's page alike, from one set of controls
  (`manage/person-controls.tsx`): the role in place, Unlock beside Locked out,
  Disable or Enable beside the state in the table, and reset, sign out
  everywhere and delete in the row's menu; on the person's page the account's
  actions are an `EndSection` with `items`, last of its column (last of the
  page on a phone): sign out, reset, then disable or enable and delete below a
  heavier rule, each its consequence in a line. Own and protected accounts show
  none of them; brokered mode keeps only disable and sign out on a federated
  account, and unlock on any.
- Manage's overview opens with four tiles (people and what stops them signing
  in, certificates' time left, their keys, the authorities' lists), then the
  accounts needing attention (`AttentionList` with `columns`: locked out High
  with Unlock for an admin, pending setup Medium, disabled still holding a
  role Low, each title opening the person) beside the roles and how people
  sign in, then the certificates to renew (`bands`: expired, within 30 days,
  classical key; Renew for a manager, each title opening the sheet) beside
  ownership (those who own or issued anything; the rest named once under it).
  The record is Activity's page.
- People is a fitted table: the person with "you", "Agency IdP" or "Keycloak
  only" and its tip, the role in place, the state with Unlock and Disable or
  Enable, the last sign-in, the nodes owned, the row's menu. The state filter
  has a choice per state with counts, the role select counts each role, and
  Clear filters sits in the toolbar once anything is narrowed. A phone's card
  says the state, the role and nodes, and the last sign-in (after a lockout
  that holds while the account is disabled).
- A person's page says their state and last sign-in in its header, then what
  needs someone about them (their lockout or setup, the certificates they
  issued that lapsed or end within 30 days, the nodes they own that need
  attention), their Profile (the role in place with what it may do, and, when
  removing it, a `ConsequenceList` before Remove role), their Sign-in (what
  Keycloak still asks, the last sign-in, the lockout, refused sign-ins in their
  own record, read with `?user=`), the account's actions, their nodes, their certificates (Renew
  within 30 days for a manager) and their record as an `ActivityTable`.
- A person's nodes are those they own (the node's `owner`) and those they
  commissioned (`issuedBy`, their id or username), in service; a manager hands
  one on from there with `OwnerEdit`. Their certificates are those whose
  `issuedBy` names them; a client certificate whose name is a node's names
  the node.
- Choices a link opens are in the address: People's `?filter=&role=` (the
  filter's states include `locked`), Certificates' `?status=&key=&authority=`,
  Activity's `?record=&outcome=&actor=`, each a comma-separated list, with
  the realm scope's `?realm=`.
- Activity is the accounts', the certificates' and the realm scope's control
  records as one, newest first, an `ActivityTable` beside `Facets` (record,
  outcome, actor). Logs paged apart are merged only down to the oldest entry
  read of a log that has more, so nothing reads as missing between them; Load
  older asks the log the merged record stops at for its next page, and no
  other (`mergedRecord`, as Renewals merges each realm's). The control log is
  every realm's in one `useInfiniteQuery` (`useAllControlEvents`), narrowed to
  the realm scope in the browser. Each log's CSV is a link, the whole record, beside its
  record's box (control's the scope's: one realm's file, or every realm's),
  and in the toolbar below `lg`.
- A person's page reads their own sign-ins (`?user=`), Keycloak's changes,
  and the account and certificate records a page at a time, merged as far as
  each is read (`mergedRecord`), with their nodes' commissioning and
  revocation, and shows the newest twelve; Activity has the rest. While a log
  has more, it says neither "No activity recorded" nor that every entry is
  there: Load older reads on.
- Certificates is a fitted table under one line (how many, from how many
  authorities, what expired and what ends within 30 days), Export CSV and
  Issue certificate in the header: the key and its class, the time left in the
  time-left colour with the day it ends, the status (a revoked one with when and
  why), where it is served with the latest probe (leading to TLS endpoints on
  that status), the row's menu.
- The certificate sheet keeps the state, when it ends and the key in view, the
  chain as conflux cert verified it now as a callout on the accent's tint (the
  critical one when it failed); its underline tabs are Overview (validity with
  the renewal window, subject, key and signature, fingerprints, issuance),
  Chain (a `TrustChain` and the verification's facts), Endpoints (each with its
  probe as a tinted band and a link to TLS endpoints) and History; Revoke
  certificate, Download and Renew are its footer.
- Authorities is an `AuthorityCard` each under one line (how many, whether
  post-quantum throughout).
- Create account and Issue certificate are `StepsForm` flows whose problems
  sit under their fields; what each hands over once is a `ShownOnce`. Disable,
  reset, delete and revoke a certificate each confirm with a `ConsequenceList`.
- A table on an overview or a person's page keeps to four or five columns, so it
  needs no toolbar; one with more rows than a page gets the search, refresh and
  pager (rule 9).

## Audit

- Guardian is the tool, not the auditor. No page says a deployment, a
  framework or a requirement is compliant or met: the overview says guardian
  supplies evidence and certifies nothing, beside the mapping's version;
  Controls says the catalogue is guardian's mapping, for the customer and their
  auditor to check, with its version. A requirement "passing" passes
  guardian's tests of its own records; a sheet says the framework's own text
  is authoritative.
- Every status is the API's and reads as its dot and word (`Mark`): a test
  failing, needing attention or passing, since exactly when; a requirement's,
  the worst of its tests' or untested, as `GET /audit/catalogue` gives it; a
  pack building, complete or aborted (neutral: a download that ended, with
  its reason, never a risk); a request open, answered (neutral), accepted or
  rejected; a review open or closed; an audit open or closed. Nothing is
  worked out in the browser that the API decides.
- Choices a link opens are in the address: Tests' `?status=&framework=&test=`,
  Controls' `?framework=&status=&control=`, Evidence's
  `?from=&to=&kind=&framework=` with the scope's `realm` (the period as the
  picker's days; the API's `to` is the instant after the last), Reviews'
  `?review=`.
- Every download is a link: an item (`evidenceHref`, for the period and realm
  on screen), a pack (`packHref`), a manifest and each signature, a review's
  CSV, the known gaps document, an audit's item and pack. A pack's link
  followed, the list is read again a moment later and polled while one is
  building (`useFollowPack`, `usePacks`).
- An item's reach: a log, every record in the period; a snapshot, as at the
  download; the CBOM, the last 90 days observed; the endpoint tests, each one's
  latest probe; the access review, the latest one closed in the period.
- The overview opens with a `TileStrip` of the six frameworks (`min`, so they
  sit in a row): each its mapped requirements of all, its requirements by their
  tests' status as the bar and the counts (what is wrong; with nothing wrong,
  what passes; with nothing run, what is untested, never "passing"), and its
  coverage as the tile's foot, Open leading to Controls. Then the tests needing
  attention (`AttentionList` with `bands`: failing, needing attention, not run;
  its own columns, area and since; Open test), beside the access review in
  progress (how far, its period, who started it, what is left and how much of
  it this admin may decide, Continue review), what outside auditors wait on
  (each leading to the request on its audit's page: Answer for a manager) and
  the recent packs (a manifest, or Build again on an aborted one's choices),
  with what can be made and the gaps every pack carries. Build evidence pack is
  the header's one action.
- Tests is a fitted table: status, the test with the requirements it maps (one
  framework's by id, or how many in how many, every one in its title), area,
  exceptions "N of M", since, owner and deadline in place (Overdue under the
  deadline); the status filter with counts and the framework select; when the
  tests last ran, how often they run and when next (the API's schedule), and
  Run tests in the header. On a phone the tests are in their status's group, a
  heading button each (failing and needing attention open, passing folded
  away), and the list's foot counts them.
- The test sheet: its area, its status with since and last run, and Overdue,
  in its header; exceptions, owner and deadline as three facts; what it checks;
  each exception; its `StatusHistory`; the requirements it supports, each with
  its own status; its area's page and Run tests in the footer.
- Controls is the framework as underline tabs with their counts, the mapping's
  version and its tip at the row's end; four tiles (mapped, and the rest
  outside guardian's records shown on request; test status; coverage; the known
  gaps, with their document); then the requirements, a fitted table (the
  requirement with its evidence named under it, test status, coverage, evidence
  and tests counted, known gaps). Build evidence pack for the framework is the
  header's action. The requirement's sheet keeps its status, coverage and
  counts in view, then the requirement as guardian maps it, its evidence (each
  a download), its tests worst first and its known gaps.
- Evidence is a long page: the period every download covers in the header,
  beside Build evidence pack; the packs (each its frameworks and scope, when
  and by whom, how it settled with what signed it or why it stopped, its
  manifest and signatures, or Build again) beside the signing keys (each its
  family and class, its fingerprint grouped in fours for the eye while its text
  stays the hex, Copy; Rotate keys for an admin, confirmed with a
  `ConsequenceList`); then the items with search, kind, framework (a chip that
  removes it) and Clear all.
- Build evidence pack is three steps: the frameworks as checkboxes with Select
  all and Clear; the period (each problem under its field) and the realms as
  checkboxes (every realm, unless the page or an aborted pack named some); the
  review: every choice with Change, the contents by how far they reach, what
  cannot be made on the medium tint, how the pack is signed and verified.
- Access reviews opens with the review in the address, or the newest open
  one: its title and state, who started it and its period, its close's reason
  beside Export CSV and Close review; how far it has got, split by who may
  still decide each row (decided, for this admin, for another admin, no
  eligible reviewer); its separation of duties on the medium tint before
  anyone acts; each account with its role, its access in the period, its last
  sign-in and its decision in place. Every review follows, newest first, the
  one above marked.
- Access reviews say their separation of duties before anyone acts, exactly as
  the API enforces it: one's own row is shown as theirs, its pencil disabled
  with the API's words; the starter decides no admin's row, and closes only
  when no other admin is enabled now; every row some admin may decide is
  decided before the close, and one nobody may decide says so and stays
  undecided. A review closed by its starter, or with such a row, records that
  it had no independent reviewer, and says why; its close says so first, after
  what closing does (`ConsequenceList`): with two admins, every review does. A
  decision changes nothing: People does that.
- Audits is a fitted table: each audit's frameworks, period, its external
  auditors (by name, and how many admitted and removed) and its requests (how
  many wait on someone, and how the rest settled), as the list counts them,
  and its state; search, status with counts and framework.
- The auditor workspace (Auditors, `/audit/audits`) reads only `useOperator`,
  never the fleet: an outside auditor (`guardian-external-auditor` alone) gets
  it as its whole console (`OutsideShell`: its audits and each one's page, any
  other address leading there). An audit's page says its frameworks, period
  and state in its header with the pack for its period; its requests filtered
  by status, each with its activity as a `Thread` and what it waits on next
  (one the address names, `?request=`, opened there: in view, focused, and for
  a manager its answer open); its members, and its evidence for its period
  (the items its frameworks call on, named, the same for an outside auditor);
  an admin's Close audit last (`EndSection`). Its own auditors raise requests
  and accept or reject answers; managers answer, pointing at the audit's own
  items; both comment; an admin opens audits, admits and removes members, and
  closes them. A closed audit is read, not written: its writes stay, disabled
  with the reason, and it cannot be opened again.

## Shared states

One pattern per job, every page the same (`states.tsx`, `NoMatch`, `Loading`):

- **None yet** is an `EmptyState` on the panel or page it stands for
  (`emptyCard` where it replaces a whole panel): the mark of what is missing
  on the muted square, the title ("No nodes commissioned") with its tip, one
  line of what fills it, the one action that does (a realm's Commission node,
  a new certificate authority; none where the page's header already holds
  it), and a note under it. Nothing observed yet (Discover) is the same, its
  action the observer's command with Copy and View observers.
- **No results** is `NoMatch` under the table: the page's own sentence, what
  narrowed it, and Clear filters. A panel's empty list ("No renewals recorded
  in office.") says it in the same place, `className="py-6"`.
- **Loading** keeps the part's shape: a table's toolbar and header stay and
  its rows are placeholders (`shape="rows"`), an overview's figures are tiles
  (`figures`), a sheet's facts are facts (`facts`); a sheet keeps the name it
  was opened by.
- **A read that failed** is a `ReadError` in its panel, the rest of the page
  working: "Accounts could not be loaded", the API's words, Retry (the query's
  `refetch`; several at once, `retryAll`) and the answer's status ("HTTP
  503"). It is never folded into a table's no-results line.
- **A page a role may not read** is `RoleRequired` (through `NeedsAuditor`):
  Auditor role required, and who may.
- **Banners** are under the page's pinned header (`BannerSlot`, which only
  the signed-in console provides, so an outside auditor's pages have none):
  the level's tint with a rule down its left, the condition in bold, what it
  means, the API's words in mono, its link. The signer down is critical, an
  alert, and cannot be dismissed; a failing renewal and a cut tree are a
  status; bootstrap-admin can be dismissed and folds to one line on a phone.
- **Toasts** (`g.flash`) and the idle warning are the theme's toast and
  `IdleSignOut`'s alert dialog, unchanged.

## Settings and Stack & compliance

- Settings is read-only: its sections are underline tabs in its pinned header
  (`?section=`, the realm credential when none is named), a section that needs
  attention marked (the realm credential by its time left or a failing
  renewal; General by a missing API URL or a Node.js image that is not
  FIPS-validated). Each section is a table of setting (its why in a tip),
  value and state (the dot and the word), and where on the host it is set; a
  phone stacks the three. The realm credential opens with its days left and
  the last renewal, and ends with how a new one is put in place on the host,
  each command with Copy. No pencil: the API has no settings routes.
- Stack & compliance opens with four tiles (services up, conflux builds served
  and any release refused, nodes exporting, post-install steps verified), then
  the checklist (each step Complete or Not verified, who verifies it, the link
  to where it is done) beside the platform services (`useHealthServices`) and
  the compliance profile (idle sign-out, the Node.js runtime, the SC-8 gap,
  host prerequisites the operator's); then the conflux served, the telemetry
  pipeline stage by stage, and the network exposure.
- The sign-in page says where it is (the deployment, its address and
  profile; live, the host and profile, since nothing answers before sign-in),
  why the last sign-in came back, the use notice, what Keycloak then asks for
  in order, and Sign in. Keycloak's page is guardian's theme
  (`keycloak/themes/guardian/login/`): the same card, the profile's notice
  gating the form (AC-8), its colours the console's theme values copied into
  `guardian-login.css`, light and dark.

## Status history

`StatusHistory` is a record's changes of status, newest first: each its day in
mono, the status it left (muted, its mark and word), an arrow and "to" for a
screen reader, the status it came to (in the page's colour), and what it stood
at then at the line's end ("1 of 17", muted when nothing was found). The oldest
says where the record starts ("First run") in place of a status left. Only
changes are recorded, so each day is exactly when the status began. A test's
sheet uses it.

## Thread

`Thread` is what happened to a record, in the order it happened, on a rule down
its left: each entry its kind in bold ("Comment", "Answer", "Accepted"), by
whom (mono) and when, then its words -- a comment on the muted surface, an
answer in the page's own with what it points at under it -- and a decision its
level's mark. What the record waits on next closes it, a dashed square and a
line ("Awaiting a decision by the audit's external auditors"); a record that
is settled, or read only, waits on nothing. An audit's request uses it.

## The realm scope

- One realm scope for every page, in the top bar beside the breadcrumb: "All
  realms", then each active realm with its range (`RealmScope place="header"`).
  On a phone it sits at the title's end of a page that reads a realm, pinned
  with the page's header (`PageHeader scope={<RealmScope place="page" />}`),
  a button saying the realm that opens the scope sheet from the bottom (each
  realm a radio, Done); one control is drawn at a time. None with a single
  realm.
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

- Reports holds its choices in the readiness report's card, not its header:
  the realm (the scope itself, chosen as the top bar chooses it, so the two
  always agree), the policy, the window and the network, on a phone as on a
  wide screen; the exports below read the same choices. The document the card
  opens takes them once from its address and has no control of its own.
- From `md` up the realm is the top bar's and the policy and window sit in the
  page header (the inventory's at the end of its views' row). On a phone they
  are one button at the title's end saying them ("office · 7 days · NIST /
  OMB"), opening `ScopeSheet` from the bottom: the realm as radios, the policy,
  the window and, on Reports, the network; each lands as it is chosen, and
  Done closes it. No other page's phone header holds more than the realm.
- Discover's pages open with what they are about: the overview its readiness,
  trend and coverage; the plan and TLS endpoints a `TileStrip`; Reports the
  readiness report's card, then its `ExportMatrix`. A figure is the page's colour; its level is a mark, a bar or
  a badge, never red text (Calm severity).
- The migration plan is two phases (`PHASES`): every change to what is
  exposed now (critical) first, then what harvest now, decrypt later threatens
  (high), each by the at-risk flows it fixes, its share, its running total and
  a link to its pairs; the smallest of the second phase (under 1% of the flows)
  wait behind Show all. A step is `#step-N` in the address, and a finding's
  sheet links to it. Server or Client narrows the steps (`?who=`), from the
  filter or a tile's toggle.
- A service pair's sheet is two tabs. Finding: `FindingCallout` with the
  risk's reason and what it means, then Remediation (which side, how sure, the
  API's sentence, the change and its step in the plan), Observed by, Negotiated
  and Traffic. Evidence: each attribute the observer recorded, by its name and
  the observer's. Its foot leads to the server's pairs and to the plan's step.
- A TLS endpoint reads as its status (Passing, Failing, Unreachable, Pending:
  dot, word and why), the key exchange it agreed and its class, the
  certificate it serves and how it authenticates, and, for one issued here,
  its time left from the certificates already read. Failing is High; one that
  did not answer is neutral. Failing first.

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
  `ClassMark`: its mark (classical at High, hybrid and post-quantum safe) and its
  words in `text-foreground/60`, never a badge; with its algorithm, `Algorithm`.
- A figure is the page's colour. Its level, where it has one, is a mark ahead
  of it (`ToneMark`), as `KeyFigure`, `FigureList`, `BarList`'s
  `figureTone` and a `Fact`'s `tone` draw it; a delta (a trend's "+2 pts") is
  muted mono. A bar or meter carries its level in its fill.
- Time left on what a person renews (a certificate, the realm credential) is on
  the same scale (`timeLeftTone`): expired Critical, within 7 days High, within
  30 days Medium (the page's colour), later the accent; nodes renew themselves
  and keep `toneForDays`.
- A status mark's word (`Mark`, `Overdue`, `CertStatusMark`,
  `OutcomeMark`, `StateMark`, `Lockout`) is the page's colour; the dot says the
  level.
- A meter of time left keeps `toneForDays` and fills with the accent while
  healthy (`meterTone`), never the page's black. The days beside a credential's
  meter are the page's colour; the meter carries the level.
- A count beside a page's name (the sidebar, a product's page list) is its
  level's mark and the number in the item's colour, never red text.
- An outcome (Done, Refused, Failed; Renewed, Refused) is the dot and the word
  (`ControlOutcome`, `StateMark`); a refused row in a record adds a light
  critical tint behind the row.

## Consequence list

`ConsequenceList` is what a destructive confirmation does, in order, on the
critical tint under the dialog's title: Now (what happens at once), a date
(what happens when the current credential runs out), Undo (whether and how it
can be reversed). Each line is its when, muted and short, and its what, in the
page's colour. The typed confirmation follows it ("Type ws-ops-03 to confirm",
a hint that says whether it matches), then the destructive button named for
what it does. Revoke node, Archive realm, Disable, Reset password and Delete
account, Revoke certificate and removing a person's role use it; Kept says
what stays.

## End section

`EndSection` is the last section of a record's page when that record can be
ended (a sub-realm archived): its title ("Archive office"), what it does and
what it keeps in a line or two, and the destructive button that opens the
confirmation. While the state forbids it, the button is disabled and the
reason sits beside it, describing it, so nobody reaches a refusal. A record
with several such actions (a person's account) lists them in one section
(`items`): each its consequence in a line and its button, those that cut
something off last, below a heavier rule.

## Shown once

`ShownOnce` hands over a secret nothing keeps (a temporary password, a key
made here): the medium tint as a block with the key's mark, "Shown once. Copy
it now; it cannot be retrieved later." in bold (a file: "Download it now")
and what the secret is after it; then the secret under its visible label (an
`output` named by it) with Copy, or the button that saves it and "Downloaded"
once it has. What the record now is (the account, its role, Pending setup; the
certificate's facts) follows it, then Done.

## Trust chain

`TrustChain` draws a chain of trust from its root: each certificate authority a
box indented a step under the one that signed it, an elbow joining them, its
role, its name in mono, its key with the class mark and how it was signed, one
line (what it signs, when it ends), and a note at its top end (Key sealed, Not
revoked · CRL 14, Trust anchor). The certificate a chain is for is ruled a
shade stronger; `end` adds a last box (what an authority issued, on the muted
surface). A certificate's Chain tab and an authority's Hierarchy use it.

## Authority card

`AuthorityCard` is one certificate authority: its name and its class ("Post-
quantum from root to leaf"), how it was made, its files; what it is for and its
default validity, each edited in place by an admin; its hierarchy as a
`TrustChain` down to the certificates it issued (a count, a bar, its counts and
View certificates); its revocation list, its number and next update as figures,
when it was published, where it is served, and Publish revocation list.

## Tree table

A table of things under each other (realms) keeps its columns and draws the
tree in its first cell: `treeRows` orders the rows depth first and works out
each row's lines (its elbow to its parent, the line on to its next sibling,
the ancestors' lines passing it, the line down to its first child), and
`TreeCell` indents the row a step a level and draws them, quietly, under the
names. The name is the row's link; the row opens it too. On a phone the rows
are an indented list of whole-row links.

## Compact strip

A fitted table page keeps its room for the table: its figures are a
`CompactStrip`, one short ruled card (label over a 24 px figure, its mark, a
note or one action such as Show refused, an identifier in mono), and a day by
hour is `HourBars`, a bar an hour with its parts stacked (healthy at the foot,
a refusal on top and never thinner than a few pixels), a legend and five
ticks, its words for a screen reader.

## Reach grid

`ReachGrid` joins where nodes sit and who reaches whom: a row a node, its
compartments as chips with how they got there and its pencil, then a cell for
every other node (the accent's tint and a tick: can exchange data; a dash:
cannot; muted: the same node), its words for a screen reader. Editing a row
lifts its typed set to the grid, which redraws every cell and its summary
("Preview: 5 pairs could no longer exchange data") before Move sends it. It is
a real table in its own scrolling box on a narrow screen, named "Nodes in
office that can exchange data".

## Figure tiles

- `TileStrip` is one card, the tiles ruled apart, each at least 15rem wide.
  It is one grid whose tiles each span its four rows (`grid-rows-subgrid`):
  the area and label with the tile's control, the figure and its context, the
  6 px bar, the counts. Lines sit level across the strip even when one wraps.
- The figure is `text-3xl` tabular, the page's colour; the bar is worst level
  first, with its words for a screen reader (`bar.label`); each count is its
  mark, its number and its word ("2 expire within 7 days").
- A tile's control is a link to what it sums ("Open", with the product's name
  for a screen reader) or a toggle that narrows the page beneath ("Show
  failing" / "Show all", `aria-pressed`). On a phone the tiles stack, and a
  tile that links is a whole-row link with a chevron.
- A tile may carry a `foot`, a muted fifth line under its counts (a framework's
  coverage); the strip then gives every tile the row, so the lines stay level.
  A tile named by its area alone (a framework) has no label; a label may have
  its `info` tip. A strip of more than five sets each tile's least width from
  `md` up (`min`); a phone stacks them all the same.
- A tile whose read is in flight keeps its name and shows its placeholder.
  The Overview's posture, the plan's summary, the TLS endpoints' summary and
  every Protect page's figures (overview, Realms, a realm, Telemetry, Access)
  are strips. A tile may draw a sparkline in the bar's place (`picture`); a
  count with no level has no mark.

## Attention list

`AttentionList` groups what needs someone by severity (or by its own `bands`,
in their order: a certificate expired, within 30 days, on a classical key):
Critical, High,
Medium, Low, each a muted band with its mark, its word and its count, the
counts again as soft badges in the panel's header. An item is its title (an
identifier in mono), one muted line, its area, its time left ("Expired",
"3 d", or a dash) and one outline action named for what it does ("Open node",
"Review pairs"), with what it is for after it for a screen reader; an item
with nothing to do (an auditor's view of a lockout) has none. A list of one
kind of thing has its own columns (`columns` + `cells`: an account's role and
last sign-in; a certificate's key, expiry and issuer), and an item whose title
opens it (`open`: a person's page, a certificate's sheet) makes the title that
link, apart from its action. On a phone an item is one whole-row target (what
its title opens, else its action): its title, then its area and time left (or
its action, or its line), and a chevron. Within a level, the fleet first. A clock's level
is the time-left scale; a certificate within 30 days is Medium.

## Export matrix

`ExportMatrix` says what each file is and holds once (`ExportFormat`: format,
contents), over a row per scope, every realm first, then each realm, with its
figures (pairs, the quantum-safe share as a meter) and a column per file, so
each download sits under its format. A file is a link the browser saves,
named for a screen reader ("Download office CBOM") with the file's name in its
tooltip. The row the page is scoped to stands out, its first file the primary
button; a row with nothing says "Nothing to export" once, across its files.
Its foot says what every file is read against (coverage). On a phone each row
is an item with its files under it.

## Finding callout

`FindingCallout` opens a finding's sheet: the level's soft tint as a block, an
icon, the verdict in bold ("RSA key transport, no forward secrecy.") and what
it means after it, every word the page's colour. One per sheet, above the
facts that back it; it is a region named Finding.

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
- A page with views of its own passes its tabs as `below` (Inventory's
  Connections, Algorithms and Observers; Controls' frameworks): a row the
  header's width at its foot, pinned with the title. The header then ends at
  them and draws no hairline of its own once scrolled (its shadow stays): the
  tabs' rule is its edge, and a line under the tabs rules its own
  (`group-data-stuck/head`). What may fold on a phone sits in a `HeaderFold`,
  its padding inside the fold so nothing of it is left folded (the
  inventory's coverage line); only a line or two folds, since the room a fold
  took is kept under the header until the page has scrolled past it, and a
  tall fold leaves a blank band. So Controls' `ProductPages` sits over its
  `Page` on a phone, not in the header, and not inside the `Page` either:
  the header's sentinel sits where its `Page` starts, so anything over the
  header inside it makes the header take the page for scrolled too soon.
  Each of the two pages calls `toPageTop` as a view is chosen, since the tabs
  are in reach from anywhere down the page. Settings' header is `StickyHeader` with
  `UnderlineTabs`' `frame`, the same edge by hand, because its tabs carry
  their panels; it does not call `toPageTop`.
- On a phone, once scrolled, the title shrinks to `text-xl` on the same line
  height and the description folds (`HeaderFold`, inert while folded), the
  room it took kept below the header so nothing beneath moves; the realm scope
  at the title's end and the actions, at the full width, stay.

## Printing

A page made to be printed (Discover's readiness report) marks everything but
what prints `print:hidden`; the shell keeps itself off the page (the console
layout hides the sidebar, the header, the banners and the tab bar in print).
The print button calls the browser's own print, which needs no route. Its
print styles are its own `<style>`, theme variables only:

- what must be on every page (the handling marking) is a `position: fixed`
  band at the top and the foot, which every browser repeats, inside a table
  whose header and footer (which repeat too) keep its room (`PrintFrame`); on
  screen the document draws its own bands and there is no frame;
- `@page` margin boxes add the short id and "Page X of Y" where Chromium
  prints them; no page size, which the print dialog chooses; any value put
  into CSS is escaped (`cssString`);
- `break-*` keeps a finding, a table row and the cover whole, and
  `print-color-adjust: exact` keeps the marks' colours;
- a dark console prints light: `.dark` comes off on `beforeprint` or the print
  media query and goes back after (`usePrintLight`);
- what the phone draws as a list (findings, deadlines) prints as the wide
  screen's table and line: a printed page is narrower than `md`.

## Readiness report

Discover's readiness report is the API's document (`GET
/realms/:id/inventory/report`, `GET /inventory/report`), laid out, never worked
out: its marking, a cover with the designation block (marking, prepared for,
prepared by with their role (`roleWord`), generated, report ID, scope,
policy and profile, the last field across the row where the count is odd),
document control (with the distribution and the access record), then 1 the
executive summary (the overall rating and one sentence on what it means,
whose items it counts, guardian's own named as such, and for a clear rating
what could not be assessed; then the pairs and guardian's own endpoints and
certificates counted apart, so that the figures, each level its pairs plus
guardian's own, add up to what the sentences say, a scope with no
cryptographic pair saying so rather than a share of nothing; a `MixBar` of
the pairs' tiers, captioned as service pairs,
top priorities, already in good shape, the deadlines), 2 scope and method (in
scope, out of scope, method, rating criteria, limitations), 3 the findings
summary, 4 each finding in full, 5 the roadmap (`DeadlineLine` and the steps),
6 the controls,
7 the changes (`TrendChart` at a fixed width), and appendices of coverage, the
files holding the full pair list, and terms.

- **It is the exception to rule 6's short helper text**: a document is read
  whole, and printed, so its words are on the page.
- **Its names are the ones security reports use**, so an assessor finds each
  where they expect it: a finding's fields are Affected, Description, Risk,
  Recommendation, Change needed on, Fix by and How to verify, its example
  pairs' last column Assessment, and the rating criteria's columns Severity,
  Criteria and Fix by.
- **Each view is a new report.** The API records every read under the id the
  report carries, so the document reads once (`useReadinessReport`), takes its
  scope from the address once, and offers only "Print or save as PDF" and a
  way back to Reports: no control that could read it again. Its scope is
  chosen on Reports' card, whose foot says opening one is recorded.
- **On a phone** the findings are a list and the deadlines a column; every other
  table scrolls in its own focusable box (`ScrollBox`). Nothing scrolls the
  page sideways.
- **Its levels** are the finding's soft badge (`SeverityBadge`: Critical, High,
  Medium, Informational on the calm scale) and `ToneMark`s on the figures; the
  overall rating (the API's `posture`) is a tint on the level's colour.

## Motion

- `ConsoleMotion` wraps the console in `app/(console)/layout.tsx`.
- `Page` enters with `enter` (a fade and an 8 px rise). Siblings that arrive
  together take `stagger` on the parent and `staggerItem` on each: `TileStrip`
  does, the realm cards do.
- What is chosen slides to the next choice with a shared layout: a
  `motion.span` with `layoutId` and `transition={slide}`, rendered in the
  chosen item only. `NavMark` (rail and sidebar), the tab bar's mark, `ActiveThumb`
  (filters, the sheet's tabs) and the palette's highlight are built so. The
  mark sits outside anything that clips (`overflow-hidden`), or it cannot
  travel; one `layoutId` per instance (`React.useId()`).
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
  another (a realm under Realms) marks its parent. Counts keep their meaning:
  expiring nodes on Nodes, refused renewals on Renewals (auditor and up), each
  its level's mark and the number in the item's colour.
- The header is sticky, with a rule under it once the page scrolls
  (`useScroll`); from `md` up it is translucent (`bg-background/80
  backdrop-blur-md`), and on a phone opaque, so nothing scrolled beneath it
  takes the breadcrumb below AA (the tab bar is opaque too). It holds the
  breadcrumb (`Product / Page`, a realm beneath Realms, a person beneath
  People), the realm scope (`RealmScope`, from `md` up) and the jump
  palette's button; the theme and the role are in the account menu. The page's own header pins
  under it (Page header).
- `CommandPalette` lists the products, their pages, the realms, the nodes,
  the people and the audits (once something is typed; people and audits for an
  auditor and up) and the actions the role may take (Build evidence pack for an
  auditor and up; Start access review and Open an audit for an admin), from `useNavPages` and the console's data. A node
  opens its sheet where the operator is, a person their page; an action opens
  the flow its page opens. It calls no route of its own. Each result says
  where it belongs beside its name (a page's product, a realm's nodes, a
  node's realm, a person's role), what tells it apart in mono at its end, and
  a revoked node or a disabled account; what was typed is marked in it and
  searched in all three. An option's name is its title, the rest its
  description, so a spec finds "Inventory" exactly. Groups count their
  results; the footer names the keys and counts what matched.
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
