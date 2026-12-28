<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Data layer

Five rules, and nothing else talks to the API:

1. **No unified API module.** A request is made inline, in the `queryFn` or
   `mutationFn` of a TanStack Query hook, and nowhere else in the browser.
2. **Stores are Zustand `create` stores**, never vanilla stores.
3. **Query keys are hierarchical**: `[collection, id, subCollection, subId, …]`.
4. **A collection is cached as a map keyed by id.** A log — renewals, control,
   account and certificate events — stays an ordered array, newest first: its
   order is the record, and nothing looks an entry up by id. The API hands a log
   out a page at a time (`{ items, next }`), so its read is a `useInfiniteQuery`
   on `recordQuery(key, path, filters, map)`, whose `select: pageItems`
   flattens the pages into that array, and its
   `.csv` is a link (`…CsvHref`), never a fetch. A page across realms reads
   control's log as the API keeps it across them, once
   (`useAllControlEvents`), never one realm's log at a time. So is every file Audit hands
   out -- an evidence item, a pack, a manifest, a signature, a review's CSV:
   a pack is built as it downloads, so after its link is followed the pack list
   is read again a moment later, and polled while one is building
   (`useFollowPack`). Logs shown as one record (Manage's Activity: the
   account and certificate logs, and every realm's control log narrowed to
   the realm scope in the browser; Network's Renewals: each realm's in the
   scope; a person's Activity: the account and certificate logs, their
   sign-ins and Keycloak's changes) are merged by `mergedRecord` only down to
   the oldest entry read of a log that has more; Load older is that log's
   `fetchNextPage`, and a log that could not be read is the record's error.
5. **Mutations update the cache themselves** in `onSuccess` / `onSettled`, and
   invalidate only what the response cannot tell them — never the whole cache.

ESLint enforces the mechanical parts: `fetch` outside `hooks/` (and
`lib/query.ts`'s `recordQuery`), a
`useQuery`/`useMutation`/`useQueryClient` in `components/` or `app/`, and any
`zustand/vanilla` import are errors.

| State | Lives in | Rule |
| --- | --- | --- |
| Anything the API owns | the TanStack Query cache | every read a query, every write a mutation, both in a hook in `hooks/` |
| What the whole app reads | a Zustand store in `stores/` | identity and choices — never a copy of an API record |
| One component's business | `useState` | if one screen owns it, it is not a store's |

## Hooks — one file per resource, requests inline

`hooks/use-guardian.ts`, `use-checklist.ts`, `use-health.ts`, `use-realms.ts`,
`use-realm-members.ts`, `use-nodes.ts`, `use-renewals.ts`, `use-telemetry.ts`,
`use-node-metrics.ts`, `use-inventory.ts`, `use-conflux.ts`, `use-control.ts`,
`use-defence.ts`, `use-policies.ts`, `use-jit.ts`, `use-data.ts`, `use-idp.ts`,
`use-certificates.ts`, `use-accounts.ts`, `use-service-accounts.ts`,
`use-audit.ts`, `use-me.ts`, `use-agent.ts` (a person's own AI agent: its
account, tasks, links and runs), `use-findings.ts` (what agents found, and what
people decide). Each file owns its resource end to end: its key factory, its `queryOptions`, its reads and its writes, exported from one
block at the bottom. Components import the hook — `useRealms()`,
`useCommissionNode()` — and never assemble a query themselves.
`hooks/use-console.ts` composes them for the pages and only reads (and holds
the refreshes that span resources, such as `useRefreshManageRecords`), and
`useOperator`, who the operator is and what they may do without reading the
fleet: the auditor workspace reads only that, since an outside auditor may
read nothing else.

The request is written where it is used, in full: path, method, body.

```ts
const nodesQuery = (realmId: string) =>
  queryOptions({
    queryKey: nodeKeys.nodes(realmId),
    queryFn: async () =>
      byId((await read<ApiNode[]>(await fetch(`/api/guardian/realms/${enc(realmId)}/nodes`))).map(nodeFromApi)),
  })
```

- Every path starts `/api/guardian/…` — the BFF. No call site names the API's host.
- `lib/query.ts` holds what every hook shares: `read()` turns a `Response`
  into data or an `ApiError` carrying the API's own message; `jsonBody()`,
  `byId()`, `putEntry()`, `retryUnlessAnswered`, `readOnce` for a document
  read once, and `mergedRecord()` for logs shown as one record. It builds one request alone,
  the same for every log: `recordQuery(key, path, filters, map)`, a log's page
  (`?…filters&limit=200&cursor=…`), its path and filters written by the hook
  that reads it.
- Declare each key and fetcher once with
  [`queryOptions()`](https://tanstack.com/query/latest/docs/framework/react/guides/query-options),
  so `useQuery`, `useQueries` and `setQueryData` share one typed key.
- Name hooks for what they do: `useThing` / `useThings` to read,
  `useCreateThing`-style verbs — `useMintRealm`, `useRevokeNode` — to write.
- **A shared read is polled from one place.** Every observer with a
  `refetchInterval` refetches on its own timer, and a page reads the fleet
  through dozens of components. So the reads `useConsole` composes take a
  `poll` flag: it passes `false`, and `useFleetPolling` — mounted once, as
  `FleetPoller` in the `(console)` layout — is the one reader that passes
  `true`. A read only one panel makes, a node's history say, polls from that
  panel. With fixtures nothing polls.

## Keys — hierarchical, along the resource path

A key factory per resource, each level built from its parent's, colocated with
the queries that use it ([Effective React Query Keys](https://tkdodo.eu/blog/effective-react-query-keys)):

```ts
realmKeys.realms                     ["realms"]
realmKeys.realm(id)                  ["realms", realmId]
realmMemberKeys.forRealm(realmId)    ["realms", realmId, "members"]
checklistKeys.all                    ["guardian", "checklist"]
nodeKeys.nodes(realmId)              ["realms", realmId, "nodes"]
nodeKeys.node(realmId, nodeId)       ["realms", realmId, "nodes", nodeId]
renewalKeys.renewals(realmId)        ["realms", realmId, "renewals"]
renewalKeys.history(realmId, filter) ["realms", realmId, "renewals", "history", { from, to, node }]
telemetryKeys.telemetry(realmId)     ["realms", realmId, "telemetry"]
telemetryKeys.series(realmId, range) ["realms", realmId, "telemetry", "series", { range }]
telemetryKeys.flows(realmId, w, top) ["realms", realmId, "telemetry", "flows", { window, top }]
inventoryKeys.plan(realmId, filters) ["realms", realmId, "inventory", "plan", { window, source, policy }]
inventoryKeys.readiness(id, filters) ["realms", realmId, "inventory", "report", { window, source, policy, narrative }]
inventoryKeys.allReadiness(filters)  ["inventory", "report", { window, source, policy, narrative }]
inventoryKeys.agentPlan(id)          ["realms", realmId, "inventory", "plan", "agent"]
inventoryKeys.narrative(id)          ["realms", realmId, "inventory", "report", "narrative"]
inventoryKeys.allNarrative           ["inventory", "report", "narrative"]
controlKeys.all                      ["control-events"]
controlKeys.latest()                 ["control-events", { limit }]
controlKeys.blocks(realmId)          ["realms", realmId, "blocks"]
controlKeys.quarantines(realmId)     ["realms", realmId, "quarantines"]
controlKeys.events(realmId)          ["realms", realmId, "control-events"]
controlKeys.nodeEvents(realmId, id)  ["realms", realmId, "control-events", { node }]
controlKeys.compartments(realmId)    ["realms", realmId, "compartments"]
policyKeys.all(realmId)              ["realms", realmId, "policies"]
policyKeys.list(realmId, k, s)       ["realms", realmId, "policies", { kind, status }]
jitKeys.all(realmId)                 ["realms", realmId, "jit-grants"]
jitKeys.list(realmId, status)        ["realms", realmId, "jit-grants", { status }]
defenceKeys.all                      ["defence"]
defenceKeys.overview                 ["defence", "overview"]
defenceKeys.protections(params)      ["defence", "protections", params]
defenceKeys.catches(params)          ["defence", "catches", params]
dataKeys.root                        ["data"]
dataKeys.cluster(realmId)            ["data", "cluster", realmId]
dataKeys.buckets(realmId)            ["data", "buckets", realmId]
dataKeys.acls(realmId)               ["data", "acls", realmId]
dataKeys.freezes(realmId)            ["data", "freezes", realmId]
dataKeys.auditAll                    ["data", "audit"]
dataKeys.audit(realmId, filters)     ["data", "audit", realmId, filters]
idpKeys.all                          ["idp"]
idpKeys.status                       ["idp", "status"]
idpKeys.connectors                   ["idp", "connectors"]
idpKeys.links                        ["idp", "links"]
idpKeys.mappings                     ["idp", "mappings"]
idpKeys.realmSettings(realmId)       ["idp", "realm-settings", realmId]
idpKeys.siem                         ["idp", "siem"]
accountKeys.accounts                 ["accounts"]
accountKeys.owners                   ["accounts", "owners"]
accountKeys.events                   ["accounts", "events"]
serviceAccountKeys.all               ["service-accounts"]
serviceAccountKeys.events            ["service-accounts", "events"]
pkiKeys.events                       ["pki", "events"]
auditKeys.catalogue                  ["audit", "catalogue"]
auditKeys.signIns(filter)            ["audit", "sign-ins", { from, to, type, user }]
auditKeys.changes(range)             ["audit", "keycloak-changes", { from, to }]
auditKeys.evidence                   ["audit", "evidence"]
auditKeys.packs                      ["audit", "packs"]
auditKeys.signingKeys                ["audit", "signing-keys"]
auditKeys.reviews                    ["audit", "reviews"]
auditKeys.review(id)                 ["audit", "reviews", reviewId]
auditKeys.tests                      ["audit", "tests"]
auditKeys.test(id)                   ["audit", "tests", testId]
auditKeys.audits                     ["audit", "audits"]
auditKeys.auditOf(id)                ["audit", "audits", auditId]
auditKeys.auditEvidence(id)          ["audit", "audits", auditId, "evidence"]
meKeys.me                            ["auth", "me"]
agentKeys.account                    ["agent", "account"]
agentKeys.links                      ["agent", "account", "links"]
agentKeys.tasks                      ["agent", "tasks"]
agentKeys.runs(task)                 ["agent", "runs", { task }]
findingKeys.list(filters)            ["findings", "list", { realm, status, severity, category }]
findingKeys.latest(limit)            ["findings", "latest", { limit }]
findingKeys.summary(key)             ["findings", "summary", { realm, days, tz, day }]
findingKeys.finding(realmId, id)     ["realms", realmId, "findings", findingId]
findingKeys.coverage(realmId)        ["realms", realmId, "flow-records", "coverage"]
findingKeys.rerun(realmId, query)    ["realms", realmId, "flow-records", query]
```

- A child factory imports its parent's (`nodeKeys` builds on `realmKeys`); a
  parent never imports a child.
- Filters, if a route ever needs them, go **last** as one object — never in the
  middle, where they break the prefix for everything below.
- Never collapse a path into one string: no prefix can reach it.
- [Invalidation matches by prefix](https://tanstack.com/query/latest/docs/framework/react/guides/query-invalidation):
  `["realms", id]` reaches every node, renewal and telemetry entry under it. A
  targeted invalidation passes `exact: true`.

## Cache shape — a map keyed by id

A collection's query returns `Record<id, T>` (`byId()` in the `queryFn`), and
each document also has its own key. Hooks that compose several collections
(`useQueries` with a stable
[`combine`](https://tanstack.com/query/latest/docs/framework/react/reference/useQueries))
flatten the maps for the page. A read across every realm is one query per
realm under that realm's own key, combined in the browser: `useRealmTelemetry`,
`useRealmHours` (each realm's hour summed slot by slot), `useRealmInventoryMachines`,
`useFlowCoverage` (which of each realm's nodes the flow store observes),
`useAllRealmFlows` (Network's network view: every realm's last hour of flows
at its top 100, from the one `flowsQuery` the Telemetry page's `useRealmFlows`
reads too, so the two share entries; never polled),
and `useRealmInventories`, whose entries are a
one-realm read's own, so the Overview's sums and Discover's pages share one
cache. `useScopedInventory` sums them into the one shape every Discover page
draws, one realm or all, and `useScopedPlan` puts each realm's migration plan
in the plan's order, and `useScopedAgentPlans` reads each realm's AI agent plan, never polled:
it changes only when the agent publishes one. Where the API answers across realms itself, the read is
one: `useLatestControlEvents` is `GET /control-events?limit=5`, every realm's
latest under `controlKeys.latest()`.

A document query seeds itself from its collection's map, with
`initialDataUpdatedAt` so staleness counts from when the map was fetched
(`useNode`).

## Mutations — write the response back, invalidate only what it cannot say

[Updates from mutation responses](https://tanstack.com/query/latest/docs/framework/react/guides/updates-from-mutation-responses)
come first; invalidation is for what the response does not contain.

- **`onSuccess` writes the returned document** into its collection's map and its
  own key with `putEntry()` — immutably, and never into a map nobody has loaded.
- **`onSettled` invalidates only what the API alone can say**, by its full key
  with `exact: true` — commissioning or revoking a node refetches that overlay
  realm's telemetry and nothing else. A log invalidates its own prefix, which
  holds the record and its latest page and nothing else: every control write
  reaches its realm's `controlKeys.events(realmId)` and every realm's
  `controlKeys.all` that way.
- Callbacks take the query client from their trailing `context`
  (`onSuccess(data, variables, onMutateResult, context)` → `context.client`), so
  the cache write lives in the mutation definition, never in a click handler.
- Optimistic updates only where the latency shows, in the
  [documented shape](https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates):
  `onMutate` cancels, snapshots and writes; `onError` restores; `onSettled`
  invalidates the one key it touched.
- Read-once documents opt out of refetching: the manifest query and the
  readiness report's (`useReadinessReport`) take `readOnce` (`staleTime:
  Infinity`, `gcTime: 0`, `retry: false`, no refetch on focus or reconnect) — the API logs
  every fetch of a manifest, and records every read of a report under the id
  it answers, so the next visit to the page is a new report.
- A mutation whose answer carries a secret — a manifest, a password — is
  `gcTime: 0`, so the mutation cache lets go of it with the dialog. The dialog
  that shows it opens only if the one that asked is still open
  (`replaceModalIf`), and forgets it once it has closed (`useLatest`'s
  `forget`, from `onOpenChangeComplete`); one that hands over its own answer
  -- a key, a control credential -- does both with `useOnce`. A sheet lets go
  of what it showed the same way, so its reads stop with it.

## Stores — Zustand `create`, in `stores/`

```ts
const useUiStore = create<UiState>()((set) => ({ drawer: null, openNode: (id) => set({ drawer: id }), … }))
```

- `stores/session.ts`: who is signed in, live or fixtures, and the deployment
  settings no route reports. `stores/ui.ts`: the open sheet, the open dialog,
  dismissed banners. `stores/scope.ts`: the realm scope the top bar chooses for
  every page, one realm's id or every realm (`ALL_REALMS`), kept in step with
  the address's `?realm=` (`components/console/realm-scope.tsx`).
- Select narrowly; a selector that builds an object or array is wrapped in
  [`useShallow`](https://zustand.docs.pmnd.rs/learn/guides/beginner-typescript).
- **A store never holds an API record.** It holds the pointer — an id — and the
  record stays in the query cache under its key.
- **Stores are filled only in the browser.** They are module-level, and a server
  renders many requests at once, so `SessionHydrator` hands the server layout's
  session to the store in the browser, and no Server Component reads a store.
- **Signing out leaves, then forgets.** The sign-in page empties both layers
  on arrival — `queryClient.clear()` and every store's `reset()`
  (`useForgetSession`) — so whoever lands there, signed out or with a session
  that ended, starts from nothing. Never clear while the signed-in pages are mounted:
  every mounted query rebuilds and refetches against the ended session.

## Providers

`QueryProvider` (TanStack's
[App Router setup](https://tanstack.com/query/latest/docs/framework/react/guides/advanced-ssr):
a new `QueryClient` per server render, one for the browser, `staleTime` above 0)
in the root layout; `SessionHydrator` inside the signed-in `(console)` layout.

# The BFF

The browser never holds a token. `app/api/auth/*` runs Keycloak's
authorization-code + PKCE flow as a confidential client, checks the ID token's
issuer, audience, expiry and nonce, and keeps the session server-side behind an
httpOnly cookie; `app/api/guardian/[...path]` forwards the operator routes to
the API with the bearer attached and the operator's address in
`X-Forwarded-For`. With no `API_INTERNAL_URL` the same route answers from the
fixtures (`lib/server/fixture-backend.ts`), one in-memory fleet per browser, so
`pnpm dev` and the UI suite need no stack. They refuse a role what the API
refuses it: each route's allowed set (`ALLOWED`) mirrors the API's
`@RequirePermission` resource catalogue (`permissions.ts`), evaluated over
`EFFECTIVE_ROLES` and manager realm scope.

- **The mode is decided at request time.** One image serves fixtures and live, so
  a Server Component awaits
  [`connection()`](https://nextjs.org/docs/app/api-reference/functions/connection)
  before it asks `dataMode()` or `liveConfig()` — otherwise `next build`, which
  runs with no `API_INTERNAL_URL`, prerenders the fixture answer for good.
- **An outside auditor's console is its audits alone.** An account holding
  `guardian-external-auditor` and no role of the ladder is not sent to the
  no-role page: `consoleInit` marks its session `externalAuditor`, and the
  `(console)` layout draws `OutsideShell` in place of the shell -- the audits
  it is a member of at `/audit/audits` and `/audit/audits/[id]`, any other
  address leading there, and no read of the fleet. With fixtures it is the
  `guardian_fixture_role=external-auditor` cookie, which the fixture audit area
  answers as the API answers such an account.
- **Roles follow the token, not the sign-in.** Every refresh re-reads the
  operator through the API's `/auth/me`, one refresh per session at a time —
  the refresh token is single-use, and a page fires a dozen queries at once.
  When the API refuses a token (401) because an admin changed the account, the
  BFF refreshes and asks again as whoever the account is now — twice at most,
  since a refresh in the very second of the change carries that second, which
  the API accepts only while it lasts (`docs/identity.md`, Limits); a refresh
  Keycloak refuses ends the session, and one it cannot answer — Keycloak
  restarting — is a 503 that ends nothing. In the browser `useMe()` polls the
  same, and a 403 on any write re-asks it (`lib/query-client.ts`), so an open
  page follows a role change within seconds. An account whose role of the
  ladder is taken away asks nothing of the fleet: it is told it has no role,
  or, holding `guardian-external-auditor`, the layout is asked again and draws
  the outside auditor's console. Once the console has shown, a read that
  starts later (a sub-realm just minted, a role that reads more) loads in its
  own place: `ConsoleGate`'s skeleton is for the first read alone.
- **The cookie has no lifetime; presence does.** The session lasts as long as
  its refresh token, and the console signs out after the idle period Keycloak
  gave the sign-in with no key, click, scroll, touch or return to the window in
  any tab, warning a minute before (`components/console/idle-sign-out.tsx`,
  AC-11, WCAG 2.2.1). Polls never count: they refresh the token, which to
  Keycloak is a session in use; nor does an element taking focus, so the
  warning focusing its own button does not close it.
- **Nothing is held for a caller with no session** beyond a bounded set of
  sign-ins in progress (`lib/server/session.ts`), and a request body is read
  only after its session is checked, as it streams in, and given up (413) once
  it passes the API's own 100 KB in bytes, whatever its Content-Length said.
- **In the stack it sits behind caddy**, on one address with Keycloak at `/auth`.
  `GUARDIAN_APP_URL` is where the browser reaches it and what Keycloak's redirect
  URIs name; the back channel — token exchange, refresh, the API — runs on the
  compose network (`OIDC_INTERNAL_ISSUER_URL`, `API_INTERNAL_URL`).

# Theme

`app/globals.css` is the theme and nothing is added to it: no new colour or size
token, no Tailwind palette colours, no arbitrary font sizes. Status colour goes
through `lib/guardian/tone.ts`. Secondary text on a `bg-muted` surface is
`text-foreground/60` — `text-muted-foreground` falls short of WCAG AA there.
