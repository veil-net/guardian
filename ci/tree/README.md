# The CI tree

Static offline realm-tree fixture (`formatVersion: 1`, valid until `2036-11-01`)
used by unit tests that parse or round-trip a committed credential sample
(`conflux-node.sample.spec.ts`, `guardian.credential.spec.ts`) without requiring
a live secret.

**Live CI suites (`api`, `system`, and `test:e2e`) run under binaries from
`veil-net/anchor-public-releases` (both `latest` and `dev-latest` pin to the single
production genesis) and a delegated offline test guardian credential
(`GUARDIAN_DEV_TEST_CREDENTIAL` / `GUARDIAN_TEST_CREDENTIAL`), not this
fixture.** Production (`latest`) and dev (`dev-latest`) `anchord`/`conflux`
binaries reject this tree because it descends from a synthetic test genesis;
only binaries compiled with `GENESIS_DIR=ci/tree` accept it, so committing
these fixture keys carries no security risk.

| File | Description |
|---|---|
| `guardian.credentials` | Base64-encoded offline Guardian realm credential fixture (`pathLen=2`, no renewal URL/token), used for offline format/sample unit tests and as the fallback when `GUARDIAN_TEST_CREDENTIAL` is unset. |
| `genesis.pin` | Genesis realm ID compiled into CI test binaries (`make release GENESIS_DIR=ci/tree`). |
| `genesis.pub`, `genesis.key` | Test genesis root keypair. |
| `parent.pub`, `parent.key`, `parent.chain` | Intermediate parent realm (`pathLen=3`) used to delegate test Guardian realms. |

## Regenerating the test credential

With access to the `anchor` repository and an unpinned `anchoradmin` build (see
`anchor`'s `Makefile`, `$(GENESIS_PIN_FILE)`):

```console
$ anchoradmin root -out guardian.key > guardian.pub
$ anchoradmin delegate -root ci/tree/parent.key -chain ci/tree/parent.chain \
      -subject guardian.pub -path-len 2 -not-after 2036-11-01T00:00:00Z -out guardian.chain
```

Then assemble the JSON document and base64-encode it into `guardian.credentials`
with: `formatVersion: 1`, `kind: "realm"`, `genesis` (hex of `genesis.pub`),
`parent` (parent realm ID), `pub` (hex of `guardian.pub`), `key` (hex of the
64-byte seed at bytes 11–75 of unencrypted `guardian.key`), `chain` (base64 of
`guardian.chain`), `notAfter`, `issuedAt`, and no `renewalUrl`/`renewalToken`.
