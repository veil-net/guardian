# Guardian app

Operator web console for Guardian, built with Next.js 16, shadcn on Base UI,
Tailwind CSS 4, TanStack Query, and Zustand. It also acts as the
backend-for-frontend (BFF) described in
[docs/architecture.md](../docs/architecture.md): it runs the Keycloak OIDC
authorization-code flow, stores sessions server-side behind httpOnly cookies,
and proxies API calls so tokens never reach the browser. In a deployed stack it
runs behind Caddy at `https://<GUARDIAN_HOST>/`.

When `API_INTERNAL_URL` is unset, the app runs against server-side **fixture
data**, allowing local UI development without starting the full Docker stack:

```bash
pnpm install
pnpm dev            # http://localhost:3000 — `/` redirects to sign-in; any credentials enter fixture mode
```

Live vs. fixture mode is resolved at request time rather than build time, so a
single container image supports both (Server Components reading `dataMode()` or
`liveConfig()` call `await connection()` first). To rebuild the container in a
running stack:

```bash
docker compose up -d --build --wait app
```

## Directory layout

| Path | Description |
|---|---|
| `app/(console)/` | Authenticated console routes; each page renders a view from `components/console/views/` |
| `app/login` | Sign-in page (no self-registration; operator accounts live in Keycloak) |
| `components/console/` | Shared console components, node detail sheet, and dialogs |
| `lib/guardian/fixtures.ts` | Server-side fixture fleet served by `lib/server/fixture-backend.ts`. Toggle fields on `DEPLOYMENT` or `SESSION` to preview edge states (missing credential, offline signer, failing upstream, no metrics store, `pathLen` 0 delegation, brokered login, lower operator roles) |
| `hooks/` | Per-resource TanStack Query hooks and keys; `use-console.ts` composes them for pages |
| `stores/` | Zustand stores for session metadata and UI overlay state |
| `app/api/auth/`, `app/api/guardian/` | BFF route handlers for OIDC auth and authenticated API proxying |
| `lib/server/` | Server-only modules: session store, OIDC client, API client, fixture backend |
| `lib/guardian/tone.ts` | Status-to-theme color mapping |
| `lib/guardian/canvas-colour.ts` | Numeric color extraction for `<canvas>` / WebGL rendering |

All theme tokens live in `app/globals.css`. Secondary text on `bg-muted`
surfaces uses `text-foreground/60` to maintain WCAG AA contrast.

## End-to-end tests

```bash
pnpm test:e2e                                     # build, start on :3210, run all projects
pnpm test:e2e --project=desktop                   # single project
pnpm test:e2e:ui                                  # Playwright UI mode
pnpm test:e2e:report                              # open last HTML report
E2E_BASE_URL=http://localhost:3000 pnpm test:e2e  # run against an already-running server
```

Playwright runs Chromium across three projects: `desktop` (`1440×900`), `mobile`
(Pixel 7), and `dark` (sweep, accessibility, and visual baselines in dark mode).
Tests fail automatically on any browser console error or uncaught exception.

| Spec | Coverage |
|---|---|
| `sweep`, `a11y`, `tab-rows`, `visual` | All routes: headings, titles, zero horizontal overflow, WCAG 2.2 AA (axe) on routes and dynamic overlays, horizontal tab-row scrolling, and screenshot baselines in `e2e/__screenshots__/` |
| `auth`, `welcome`, `navigation`, `brand-icon`, `oauth-return`, `compose-edge` | Sign-in validation, onboarding checklist, sidebar/mobile rail navigation, VeilNet icons, OAuth return-path validation, and reverse-proxy edge handling |
| `overview`, `discovery-only`, `capabilities-and-defence` | Overview posture, credential capability gating across sections, and Active Defence protections, catches, and layer splits |
| `protect`, `nodes`, `commission`, `realms`, `renewals`, `telemetry`, `node-telemetry`, `access`, `control`, `policies`, `jit`, `conflux`, `delegation`, `fleet-poller`, `network-layout`, `network-view` | Network fleet workflows: nodes, commissioning, sub-realms, renewals, telemetry and gauges, access/control (blocks, quarantines, compartments, subnets), network policies, JIT grants, Conflux settings, upstream delegation banners, `FleetPoller` route matching, and the 3D network map |
| `discover`, `inventory`, `endpoints`, `observers`, `plan`, `discover-agent`, `reports`, `report-steps`, `report-words` | Discovery & PQC migration: inventory, TLS endpoints, observers, migration plans, agent plans, and readiness reports |
| `agent`, `agent-activity`, `agent-clients`, `agent-link`, `agent-reads` | AI intrusion agent account, task schedules, OAuth client linking, run activity, and findings |
| `data` | Data plane cluster health, buckets, ACLs, WORM/suspect freezes, access simulator, and data activity log |
| `manage`, `accounts`, `managers`, `person`, `service-accounts-and-realm-members`, `authorities`, `certificates`, `activity`, `idp`, `settings` | Manage workflows: operator lifecycle, realm managers, person view, service accounts, PKI authorities and certificates, activity log, Enterprise IdP & SIEM integrations, and deployment settings |
| `audit`, `audit-controls`, `audit-evidence`, `audit-reviews`, `audit-tests`, `audits` | Audit workspace: compliance controls, evidence packs, access reviews, automated tests, and external audits |
| `fixture-agent`, `fixture-parity`, `fixture-roles`, `flow-kinds-words` | Fixture backend contract and role-parity tests against API DTOs and permissions |

Screenshot baselines are recorded inside the pinned Playwright Docker image (the
same image CI uses) to avoid host font differences:

```bash
pnpm test:e2e:docker                                # run the full suite in Playwright's image
pnpm test:e2e:docker --update-snapshots=changed     # update only changed screenshots
```

This requires Docker only and runs through `../ci/run.sh` using an isolated
`node_modules` cache under `~/.cache/guardian-ci`. Review screenshot diffs
before committing updated baselines.

### Against a deployed stack

```bash
../setup.sh --seed-test-users …    # standalone dev stack with one seeded account per tier
pnpm test:e2e:live                 # runs against GUARDIAN_APP_URL from ../secrets/.env
```

`e2e-live/` signs in through Keycloak as each seeded tier and tests the live
stack end to end: full admin lifecycle (create/archive sub-realm, commission
node, verify manifest, revoke node), auditor and user permission boundaries, and
Caddy/BFF access controls. It connects directly to the deployed stack URL
without starting a local server, tags test resources `e2e-*`, and cleans them up
afterward. Step screenshots are saved to `e2e-live/screenshots/`.
