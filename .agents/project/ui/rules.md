# The rules

Eleven rules, from the user who owns this console. Each says what it means in
this codebase. When two pull apart, the earlier one wins.

## 1. The UI is `app/`: Next.js, shadcn, motion

- Next.js 16 App Router. Its APIs differ from older versions: read the guide in
  `app/node_modules/next/dist/docs/` before using one (`app/AGENTS.md`).
- shadcn style `base-nova` on **Base UI**, not Radix: compose with the `render`
  prop (`<DialogClose render={<Button variant="outline" />}>`), never `asChild`.
- Icons are `lucide-react`. Charts are `recharts` through `components/ui/chart`.
- Views live in `components/console/views/`, shared pieces in
  `components/console/`, and pages in `app/(console)/` only mount a view.

## 2. Do not touch `components/ui/`

No edits, no new files, no `shadcn add`. Override a primitive's look only
through its `className` or `variant` props at the call site, and only with
theme classes. What a page needs beyond a primitive is a composite in
`components/console/`. A missing primitive is the user's call: ask.

The primitives available: alert, avatar, badge, breadcrumb, button, card,
chart, checkbox, collapsible, dialog, dropdown-menu, empty, field, input-group,
input, label, native-select, progress, separator, sheet, sidebar, skeleton,
spinner, table, tabs, textarea, toast, tooltip.

## 3. No new size or colour token; `globals.css` is the theme

- Colours: only the theme's (`background`, `foreground`, `card`, `popover`,
  `primary`, `secondary`, `muted`, `accent`, `destructive`, `border`, `input`,
  `ring`, `chart-1…5`, `sidebar-*`), with an opacity modifier where needed
  (`bg-destructive/10`, `text-foreground/60`).
- Status: `toneText`, `toneFill`, `toneBadge`, `toneForDays`, `meterTone` from
  `lib/guardian/tone.ts`, within the theme: Critical is `--destructive`, High
  `--destructive` at 60%, Medium `--foreground`, healthy `--sidebar-primary`,
  inactive `--muted-foreground`. Every status also carries a word; colour is
  never the only signal.
- A status badge is soft: its level's tint behind words in the page's own
  colour, with a 6 px square mark (`toneBadge`, `riskBadge`). No red text,
  solid red fill or red outline on a badge.
- A figure or a value is the page's colour too; its level is a mark beside it
  (`ToneMark`), a bar or a badge, never red text.
- `--primary` is too dark on dark surfaces: text and marks use
  `text-primary dark:text-sidebar-primary`, as `toneText.ok` does.
- Text and icons on the accent (a teal fill: `bg-primary`, `bg-accent`,
  `bg-sidebar-primary`) are white, `text-primary-foreground`, in both themes.
  Never `text-sidebar-primary-foreground`, which is dark in the dark theme, and
  never a muted or tone colour inside the fill. A teal fill that carries text
  or an icon is `bg-primary` in the dark theme (`dark:bg-primary`): the dark
  `--sidebar-primary` is too bright for white. The route sweep checks this on
  every page in both themes.
- A mark that is good news or a role (genesis, root key held here) is a soft
  badge, the accent's tint (`softBadge`), not a solid teal fill.
- Secondary text on `bg-muted` is `text-foreground/60`, not
  `text-muted-foreground` (AA contrast).
- Type: `text-xs` to `text-3xl` only, `font-mono` for identifiers, addresses,
  numbers in a table or a fact, and anything a person copies; a headline
  figure (a figure tile's, a card's) is tabular sans (`tabular-nums`). No
  arbitrary font size.
- The network map's canvas takes colours as numbers, read off the theme
  (`lib/guardian/canvas-colour.ts`: `themeRgb`, `toneRgb`, `cssRgb`); the
  only numbers written in are its transparent clear and the fallback for a
  variable that cannot be read. Its one computed colour is each realm's (`realmCss`:
  the accent's lightness and chroma at the realm's hue, kept clear of the
  critical red and the online cyan), so realms are told apart without a
  token of their own. The map is dark in both themes (a `.dark` box), and its
  labels follow the rules above: a level is a `ToneMark` beside words in the
  page's colour, never red text or a red outline.
- Radius is 0 everywhere. Spacing comes from Tailwind's scale.

## 4. Animation is `motion`

- `motion/react` in client components only, through the presets in
  `components/console/motion.tsx` (patterns.md, Motion), so every page moves the
  same way.
- What moves: a page entering, its tiles and cards arriving one after another,
  a step changing, an inline edit swapping between view and edit, a section
  opening or closing, rows replaced by the operator's own filter or page, the
  mark of what is chosen sliding to the new choice (the current page, a
  filter's thumb, a tab), something that opens lifting 2 px under the pointer,
  a meter filling as its page arrives. Nothing moves because a poll refreshed
  it.
- Hover and focus colour may use Tailwind's `transition-*`, as the primitives
  do; anything that enters, leaves, slides or changes size is motion.
- 150–250 ms, ease-out, no bounce, no stagger longer than 150 ms in total.
- Under reduced motion nothing animates (`MotionGlobalConfig.skipAnimations`,
  set in `motion.tsx`), and nothing depends on an animation finishing.
- One exception: Network's network view (patterns.md, Network view) is a live
  picture whose motion is what it says, a node reporting, a flow running, a
  credential about to lapse. It moves all the time, reduced motion or not,
  with its camera's flights eased over 700 ms, and stops drawing only while
  nobody can see it. Nothing else on the page moves because of it.

## 5. Consistent, and backed by the API

- The same thing has the same name, control, place and colour on every page:
  a node's state is always the dot plus word, a credential is always the meter,
  "Commission node" is always the primary action at the page header's end.
- Build from `components/console/primitives.tsx` (`Page`, `PageHeader`,
  `PanelHeader`, `KeyFigure`, `ToneMark`, `FactList`, `Meter`, `StatusDot`, `Segmented`,
  table classes) and the composites in patterns.md (`TileStrip`, `Mark`). A one-off style for one page
  is a sign the primitive needs extending instead.
- Every control maps to a hook in `hooks/` that calls a real route
  (editable.md). No control for a route that does not exist; no disabled
  control for a feature that will never ship. A design that needs a new route
  says so to the user as an API change (`api/src/…` controller, DTO, tests).
- A part whose read is in flight shows its shape in placeholders (`Loading`,
  the theme's Skeleton), with its words for a screen reader, not a spinner
  and a sentence.
- Every page, realm, node and action the role may take is reachable from the
  jump palette (⌘K, Ctrl+K, or its box in the header). It only moves the
  operator: it adds no control a page lacks.
- Permissions decide visibility: a control the operator's role may not use is
  absent, not disabled. A control the role may use but the state forbids (the
  signer is down, the credential has no delegation) is disabled with the reason in a
  tooltip.

## 6. Not busy; helper text short, in tooltips

- A page header carries a title and at most one short line (about 80
  characters). A panel header carries a title and a short meta.
- A field carries a label and, only if needed, a format hint of a few words
  ("Comma-separated", "host:port"). The explanation goes in an `InfoTip` beside
  the label, outside it, so the field's name stays the label alone.
- Any paragraph of explanation becomes an `InfoTip` beside the thing it
  explains, or a tooltip on the control itself. Tooltip copy: one or two short
  sentences, plain words, no jargon the operator did not type.
- Never hide what a person needs to act safely: the consequence of a destructive
  action is written in its confirmation dialog, and a blocking state (signer
  down, credential expiring) stays visible as a badge or banner.
- One accent per region: one primary button, one highlighted figure.

## 7. Actions carry their colour

The `Button` variants, by role (patterns.md has the full table):

- `default` (primary): the one main action of a page, dialog, sheet or step.
- `outline`: secondary actions beside it (Cancel, Back, Download again).
- `ghost`: icon-only and in-row actions (edit pencil, refresh, row menu).
- `destructive`: anything that cuts something off or removes it (Revoke, Block,
  Disable, Archive, Delete), in the sheet's footer or a dialog, never beside a
  primary in a way that invites a slip.
- `link`: navigation inside text or a panel header ("All nodes").

Icon-only buttons have an `aria-label` and a tooltip. A disabled button has its
reason in a tooltip on a wrapping `span` (a disabled button takes no pointer
events). A pending button shows a `Spinner` and says what it is doing
("Signing…").

## 8. Complex flows are steps

Any flow with more than one group of decisions, or more than four fields, is a
`StepsForm` flow (patterns.md): one group per step, a labelled progress header
("Step 2 of 4 · Identity"), Back and Next, a review step that lists every
choice with a Change back to it, and the final button named for what it does
("Commission and sign"). Each step validates before Next, and says a field's
problem under that field. Commissioning a node, creating a sub-realm,
creating an account and issuing a control credential are built this way.

## 9. Tables: pagination, filters, search, refresh

A table with five or more columns, or more rows than one page, has a
`DataToolbar` above it (search, filters, refresh, last updated) and the
`DataPager` below it. Search names what it searches in its placeholder. Filters
show their counts. Changing a filter or search returns to page 1. An empty
result says so and offers "Clear filters". A filter that a link can open sits
in the URL (`/nodes?filter=expiring`). Rows the operator's filter or page
replaced fade in (`TableRows`); a search keystroke or a poll changes them in
place. The header row is sentence case, muted, on the card.

## 10. Phone friendly

- Every screen works at 390 px with no sideways page scroll.
- A many-column table becomes a card list below `md` (patterns.md, Phone list);
  a table that must stay a table scrolls inside its own `overflow-x-auto` box.
- The page header's primary action stays reachable at the top, the full width,
  pinned there as the page scrolls; the description folds away once it does.
  Toolbars wrap. Grids fall to one column.
- The tab bar moves between the six sections: Discovery, Defence, Network, Data,
  Manage and Audit (Overview reachable from the header mark). Sections lacking
  their credential capability stay visible with a lock icon and render the
  capability-disabled page with the animated `VeilnetMark` background. Each
  leads to its section's overview, which lists its own pages at its top
  (`ProductPages`); Stack & compliance and Settings are in the account menu.
  Nothing sits under it: the page ends clear of it.
- A sheet comes from the bottom, under the thumb, up to just below the top.
- Dialogs keep a `max-h` with the body scrolling and the footer pinned.
- Touch targets: a whole list row is the target; standalone touch actions use
  `size="lg"` or `size="icon-lg"`; tooltips open on tap (`InfoTip` does).

## 11. What you can see, you can edit, right there

- Every value the API can change, and the operator's role may change, has an
  edit button right beside it (a ghost pencil, `size="icon-xs"`, always shown),
  not in a menu or another page. It turns the value into its input in place,
  with Save and Cancel beside it (patterns.md, `InlineEdit`). A role is changed
  this way too: choosing it and pressing Save is the confirmation.
- A list of values that are edited together (compartments, networks) is edited
  as a group, in place, with one Save.
- Values the API cannot change show no pencil.
- What cuts something off (revoke, block, disable, archive, delete) still
  confirms in a dialog that states the consequence; the button that opens it
  sits beside the value it changes.
- A read that is itself an order to a node (what it serves) is asked
  only when the operator opens the edit.
