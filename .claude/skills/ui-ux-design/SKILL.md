---
name: ui-ux-design
description: UI/UX design and optimisation for the guardian console in app/ (Next.js 16 App Router, shadcn base-nova on Base UI, Tailwind v4, motion). Designs first as a mock-up on a Design canvas for the user's approval, then implements. Use when asked to design, redesign, polish, declutter, simplify or optimise a console page, dialog, sheet, form or table; to make a screen mobile friendly; to add inline editing, tooltips, step-by-step flows, table search, filters, refresh or pagination, or animation; or to review the console's UI for consistency.
---

# Guardian console UI/UX

The console is an operator tool. People scan it, act on one thing, and leave,
so it must be quiet, consistent and quick to operate on a laptop or a phone.
This skill is the rules for that, the order to work in, and the recipes that
keep every page built the same way.

Read before starting:

- [rules.md](rules.md): the eleven rules, each with what it means here.
  **Authoritative.** Every design and every diff is checked against it.
- [patterns.md](patterns.md): the shared composites and how to build them
  (button roles, `InfoTip`, `InlineEdit`, `StepsForm`, `DataToolbar`, the phone
  list, motion presets).
- [editable.md](editable.md): what the API lets each role change, so a design
  offers an edit only where a route takes it.
- `app/CLAUDE.md` and `app/AGENTS.md`: the data layer, the BFF and the theme
  rules. They still hold; this skill never overrides them.

## Ground rules that cost the most when broken

- **Never edit `app/components/ui/`.** Not a class, not a variant, not a new
  file from `shadcn add`. Compose what a page needs in `app/components/console/`
  (or `app/components/` for the shell). If a design truly needs a primitive the
  folder lacks (a switch, a popover), stop and ask the user first.
- **Never edit `app/app/globals.css`** and never introduce a colour or size
  outside it: no Tailwind palette colours (`bg-blue-500`), no hex or `oklch()`
  in a class, no arbitrary font size (`text-[13px]`), no new CSS variable. The
  theme is square (`--radius: 0`), so no `rounded-full` or arbitrary radius.
  Status colour goes through `lib/guardian/tone.ts`.
- **Animation is `motion`** (`motion/react`), never a hand-rolled CSS keyframe
  or a second animation library. The `tw-animate-css` classes stay where
  `components/ui/` already uses them.
- **Nothing the API cannot do.** A control exists only when a hook in
  `app/hooks/` already calls a route for it. A design that needs a new route is
  flagged to the user as an API change, never faked in the browser.
- **Design first, implement after a yes.** The user approves the mock-up before
  any code changes.

## Workflow

### 1. Read the screen as it is

Open the view under `app/components/console/views/`, the composites it uses,
and the hooks behind it. Note every control, every line of helper text, every
table, and what each role sees (`g.can.audit`, `.commission`, `.realm`). Read
the e2e specs that cover it (`app/e2e/*.spec.ts`): they pin copy, roles and
names that a redesign moves.

### 2. Audit it against the rules

Go through [rules.md](rules.md) one rule at a time and list each place the
screen breaks one, with the fix. Check [editable.md](editable.md) for every
value shown: editable through the API means it gets an edit control beside it;
not editable means it gets none.

### 3. Design it on a canvas

Load the `artifact-design` skill, then make the mock-up with the Artifact tool:
`action: "quickstart"`, `intent: "design"`, and build on the Design type it
names. One artboard per screen or state, laid out in rows:

- desktop at 1440 wide as a fluid page (`expand: "fill"`), sheets and dialogs
  at their real width: a sheet is 672 (`sm:max-w-2xl`), a dialog 448
  (`sm:max-w-md`, most forms) or 512 (`sm:max-w-lg`, one with a table or a
  long value), a stepped dialog 576 (`stepsDialog`, `sm:max-w-xl`), as is the
  command palette. None is left at the primitive's own 384,
  and a phone at 390 × 844 for every screen that changes on a phone;
- a step-by-step flow is one interactive artboard (`is_interactive: true`) the
  user can click through;
- the edit state of an inline edit is drawn, not just described.

Draw with the app's real tokens: copy the `oklch()` values from
`app/app/globals.css` for both `:root` and `.dark` into the artboard's
variables, use Inter and Geist Mono, square corners, the real button heights
(32 px default, 28 small, 36 large) and the real type sizes (12, 14, 16, 18,
20, 24, 30). Give each artboard a `dark` tweak. Use the fixture fleet
(`lib/guardian/fixtures.ts`) for names, ranges and dates, never invented data.

Then show the user the canvas link and, in the reply, the changes per screen
and every rule they serve. Stop there and wait for changes or a go-ahead.

### 4. Implement what was approved

- Animate with `motion` through the presets in `components/console/motion.tsx`,
  which already wraps the console in `MotionConfig reducedMotion="user"`
  (patterns.md, Motion); never a second wrapper or a hand-rolled keyframe.
- Build or reuse the composites in patterns.md before touching a view, so every
  page gets the same one. Extend `components/console/primitives.tsx` rather than
  restyling a page locally.
- Data still follows `app/CLAUDE.md`: a read or a write is a hook in `hooks/`;
  a component never calls `useQuery`, `useMutation` or `useQueryClient`. A
  refresh button is a hook too (patterns.md, Table toolbar).
- Copy follows rules.md, rule 6: one short visible line at most, the rest in an
  `InfoTip`; and patterns.md, Wording: the console's terms (node, host network,
  no cryptography, Not reporting), sentence case, actions named by their verb.
- Update the e2e specs that pinned moved copy or roles in the same change, in
  all three suites: `e2e/` (fixtures), `e2e-system/` (the sealed stack with real
  nodes, which CI runs) and `e2e-live/` (a deployed stack). A flow that turns
  into steps, a dialog that becomes an inline edit, a renamed button or label
  breaks the other two just as it breaks `e2e/`; walk each with the fixture spec
  that already passes beside it.

### 5. Verify

From `app/`:

```sh
pnpm install
pnpm lint
pnpm build               # before tsc: it generates the route types tsc reads
pnpm exec tsc --noEmit
pnpm test:e2e            # desktop, mobile (Pixel 7) and dark; axe runs in a11y.spec
```

If the installed Chromium is not the one this Playwright pins (a sandbox with
browsers preinstalled), point a local, uncommitted config at it with
`launchOptions.executablePath` rather than downloading browsers — and before
pushing, run the whole suite once through `e2e/docker.sh`, CI's own image and
browser. An older Chromium hides what a current one does: `scrollIntoView`
returns a Promise there, so an effect written `() => el.scrollIntoView()` hands
React a cleanup that is not a function, and closing the form throws. Effects
take a block body.

`e2e-system/` needs the whole stack and real nodes running conflux built for
the CI tree (`ci/system/run.sh --conflux FILE`, `docs/ci.md`), so it is proved by
CI's `system` job on the pull request into `dev`, before the merge.

- The visual baselines (`e2e/__screenshots__/linux/`) drift on purpose after a
  redesign. Refresh them only through `e2e/docker.sh --update-snapshots=changed` (the
  same Linux image CI uses), then look at every changed image before committing.
- Look at each changed screen at 390 and 1440 wide, light and dark, with the
  keyboard alone: every edit, step and tooltip must work without a pointer.
- The e2e config runs with `reducedMotion: "reduce"`; nothing may depend on an
  animation finishing to be usable.

Report what changed per screen, which rules each change serves, what was
verified, and anything left for the user (an API route a design wanted, a
primitive `components/ui/` lacks).
