# guardian: deploys

guardian has no release: nothing is built or published from it, and a merge into `main`
publishes nothing. So the shared release skill (`veilnet:release`) has nothing to build here.

A deployment runs `main`, at a commit and a moment the owner chooses, with `setup.sh`
([docs/deployment.md](../../docs/deployment.md)). The anchord its API runs and the conflux its
machines run come from conflux's release:

| Channel | Asked for by | conflux | embeds anchor's |
|---|---|---|---|
| `latest` (the default) | `setup.sh` | the release | `latest` |
| `dev-latest` | `setup.sh --channel dev-latest`, only where the owner names it | a dev build of a conflux branch | `dev-latest` |

A deployment is upgraded after the last of a series of schema changes has merged, since a schema
change starts its database over (docs/ci.md, "Branches"). What anchor or conflux must release
first: anchor's `latest` must hold the commit guardian's lock names, and conflux's `latest` must
carry it.
