# Patterns

The composites every page shares. Each lives once in `app/components/console/`
and is reused; none touches `components/ui/`. Read the file before using it:
the code is the reference, and this page says when to reach for which.

| Need | Use | File |
| --- | --- | --- |
| A page's title, one line, actions, its why | `Page`, `PageHeader` (`info` prop) | `primitives.tsx` |
| Helper text on demand | `InfoTip`; a field's label with its tip, `LabelWithInfo` | `info-tip.tsx` |
| Edit a value where it shows | `InlineEdit`, or `EditButton` + `EditForm` + `useEditing` | `inline-edit.tsx` |
| A flow in steps | `StepsForm` + `StepsReview` + `useSteps`, in a `DialogContent` with `stepsDialog` | `steps.tsx` |
| One choice among a few cards | `ChoiceList` | `choice-list.tsx` |
| The bar over a big table | `DataToolbar`, `TableSearch`, `TableRefresh`, `NoMatch` | `data-toolbar.tsx` |
| Pages of rows | `usePager`, `DataPager` | `data-pager.tsx` |
| Refreshing what a table reads | `useRefresh`, or one built on it: `useRefreshFleet`, `useRefreshRenewals`, `useRefreshTelemetry` (`use-console.ts`), `useRefreshAccounts`, `useRefreshControl`, `useRefreshNodeFlows` | `hooks/` |
| A node row on a phone | `NodeListItem` | `node-list.tsx` |
| Motion | `enter`, `swap`, `stepMotion`, `ConsoleMotion` | `motion.tsx` |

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
- A disabled button's reason is a `Tooltip` on a focusable wrapper `span`
  (`views/realms.tsx`, New sub-realm), never a `title`.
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
- A read that is an order to the machine (a node's networks) is asked only
  when the operator opens the edit, never at rest.

## Steps

`useSteps(count)` holds the step and its direction. `StepsForm` is the whole
dialog body: the title and one line, numbered steps (done ones lead back) or
"Step 2 of 4 · Identity" on a phone, the step sliding in, the problem under
it, and Cancel, Back and Next, or the action on the last step. It is one
`form`: Enter is Next, and on the last step it is the action. Pass `check(at)`
for each step's rules and `blocked` for a state that stops the whole flow.
`StepsReview` is the last step: every choice with an Edit back to its step,
and what to know before acting as its children. The four flows are the worked
examples: `commission-dialog.tsx`, `realm-dialogs.tsx` (new sub-realm),
`account-dialogs.tsx` (create account), `control-credential.tsx`.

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
  <NativeSelect size="sm" aria-label="Realm" …>…</NativeSelect>
  <TableRefresh refresh={refresh} label="Refresh nodes" />
</DataToolbar>
<Table>…</Table>
{rows.length === 0 && <NoMatch onClear={narrowed ? clear : undefined}>No node matches.</NoMatch>}
<DataPager pager={pager} />
```

- `usePager(rows, size, resetKey)`: put every filter and the search in
  `resetKey`, so a change returns to page 1.
- A refresh hook refetches exactly the keys the table reads (`exact`), never the
  cache around them. Polling stays `FleetPoller`'s.
- `NoMatch` sits under the table, not in it, so the phone list and the table
  share one message.
- A paged log (account activity, control activity) gets the search and the
  refresh, even with four columns.

## Phone list

Below `md` a many-column table becomes a list of whole-row buttons, and the
table hides (`max-md:hidden`, the list `md:hidden`). Both render; locators by
role skip the hidden one, so `Open <name>` stays one button per viewport. A
row's name is its visible text with a screen-reader-only "Open " ahead of it,
never an `aria-label` that leaves the visible text out (axe,
label-content-name-mismatch). Show the name, the state, one or two key facts
and the figure that needs attention; the rest is in the sheet the row opens.
Nodes, the realm page, Renewals and Telemetry all have one.

## Motion

- `Page` enters with `enter`; edits swap with `swap`; steps slide with
  `stepMotion`. Add a preset to `motion.tsx` before animating anything new.
- `ConsoleMotion` wraps the console in `app/(console)/layout.tsx`.
- Under reduced motion every animation lands at once
  (`MotionGlobalConfig.skipAnimations`). The e2e suite runs that way, so its
  checks never see a half-faded screen.
- Never animate a row or figure because a poll changed it.
