# Guardian app

The operators' web app for a Guardian deployment: Next.js 16, shadcn on Base UI,
Tailwind 4, TanStack Query and Zustand. It is also the backend-for-frontend
described in [docs/architecture.md](../docs/architecture.md): it signs operators
in through Keycloak and forwards their requests to the API, and the browser never
holds a token. In the stack it runs behind caddy, at `https://<GUARDIAN_HOST>/`.

With no `API_INTERNAL_URL` it answers from **fixture data** shaped after the API
instead, so it runs on a laptop with no stack behind it:

```bash
pnpm install
pnpm dev            # http://localhost:3000 — `/` goes to sign-in, any sign-in reaches the app
```

The mode is read at request time, not build time, so one image serves both: a
Server Component that asks `dataMode()` or `liveConfig()` awaits `connection()`
first. Against the stack, rebuild the container:
`docker compose up -d --build --wait app`.

## Where things are

| Path | What |
|---|---|
| `app/(console)/` | The signed-in routes; each page renders a view from `components/console/views/` |
| `app/login` | Sign-in. There is no registration: operators' accounts are made in Keycloak |
| `components/console/` | Shared pieces, the node sheet and every dialog |
| `lib/guardian/fixtures.ts` | The fixture fleet, server-side only: `lib/server/fixture-backend.ts` answers the API's routes from it. Flip a field on `DEPLOYMENT` or `SESSION` to see another state: no realm credential, a stopped signer, a failing upstream, no metrics store, tier1, brokered sign-in, a lower role |
| `hooks/` | One file per API resource: its query keys, its reads and writes. `use-console.ts` composes them for the pages |
| `stores/` | Zustand stores: who is signed in, and what is open |
| `app/api/auth/`, `app/api/guardian/` | The BFF: Keycloak's authorization-code flow, and the one route the browser reaches the API through |
| `lib/server/` | Server-only: sessions, the OIDC exchange, the API client, the fixture backend |
| `lib/guardian/tone.ts` | How status maps onto the theme's colours |
| `lib/guardian/canvas-colour.ts` | The theme's colours as numbers, for what draws on a canvas |

The theme is `app/globals.css` and nothing else: no colour or size token is
added anywhere. Secondary text on a `bg-muted` surface is `text-foreground/60`,
because `text-muted-foreground` falls just short of WCAG AA there.

## End-to-end tests

```bash
pnpm test:e2e                       # builds, starts on :3210, runs every project
pnpm test:e2e --project=desktop     # one project
pnpm test:e2e:ui                    # Playwright's UI mode
pnpm test:e2e:report                # the last run's HTML report
E2E_BASE_URL=http://localhost:3000 pnpm test:e2e   # against a server already running
```

Playwright drives Chromium in three projects: `desktop` (1440×900), `mobile`
(Pixel 7) and `dark` (the sweep, accessibility and screenshots again in the dark
theme). Every test also fails on a console error or an uncaught exception.

| Spec | Covers |
|---|---|
| `sweep` | Every route: its heading and title, no sideways scroll, no WCAG 2.2 AA violation (axe) |
| `a11y` | The same axe check on what only appears on demand: the node sheet, each dialog, the user menu |
| `auth` | Sign-in validation and autocomplete; no registration route |
| `navigation` | Sidebar links and current state, the phone slide-over, collapsing, the user menu, theme |
| `dashboard`, `nodes`, `commission`, `realms`, `renewals`, `telemetry`, `settings` | Each page's behaviour: filters, paging, keyboard, the manifest download and copy, CSV export, validation messages |
| `accounts` | The people who sign in: created, re-roled, disabled, reset and deleted within the API's rules; a temporary password shown once, and never when it lands after its dialog closed |
| `control` | Realm control through each realm's admin node: blocks, compartments and networks served, the record of each, and with console control off, a control credential for the CLI |
| `node-telemetry` | The node sheet's telemetry: gauges, the OTLP history over a range, and its flows |
| `network-view` | Protect's network map in three dimensions: what it drew, flows for an auditor and up, a row lifting its node, Ctrl and the wheel, nothing drawn at rest, a new node moving none, the list alone without WebGL, each context released |
| `delegation` | This guardian's own delegation offline, failing to renew, and cut from the tree above: what is said, where, and that nothing stops |
| `visual` | Screenshots of each page and overlay against the baselines in `e2e/__screenshots__/` |

The screenshot baselines are recorded in Playwright's own image, which is where
CI runs the suite, so they do not depend on the fonts of whoever ran it last:

```bash
pnpm test:e2e:docker                           # the suite as CI runs it
pnpm test:e2e:docker --update-snapshots=changed  # re-record after an intended visual change: only the screenshots that differ
```

It needs Docker and nothing else. Like every CI check it runs through
`../ci/run.sh`: as you, with its own `node_modules` under `~/.cache/guardian-ci`,
so your local install is never touched. Review the image diff before committing
new baselines.

### Against the deployed stack

```bash
../setup.sh --seed-test-users …    # a standalone dev stack, with one operator per tier
pnpm test:e2e:live                  # through caddy, at GUARDIAN_APP_URL from ../secrets/.env
```

`e2e-live/` signs in through Keycloak as each seeded operator and drives the real
API with the realm credential the stack holds: an administrator's day (a sub-realm
minted and archived, a node commissioned, its manifest downloaded and checked,
the node revoked), what an auditor and a user can and cannot do, what caddy
routes and refuses, and what the BFF refuses. It starts no server — the app
is reached exactly as an operator reaches it — and it shares the stack's
database, so it names what it creates per run and revokes and archives anything
named `e2e-*` it leaves behind. Screenshots of each step land in
`e2e-live/screenshots/`.
