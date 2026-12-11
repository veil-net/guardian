# The CI tree

Test-only realm tree used by Guardian's automated test suites: a genesis root,
a parent realm beneath it, and a Guardian realm beneath that — matching the
hierarchy of a production deployment credential. Valid until `2036-11-01`.

**Production and dev binaries reject this tree.** Every published `anchord` and
`conflux` binary is compiled with either the production (`latest`) or dev
(`dev-latest`) genesis pin and refuses to start or sign under any other genesis.
Only test binaries compiled from `anchor` source with `GENESIS_DIR=ci/tree`
accept this tree, so committing these fixture keys carries no security risk.

| File | Description |
|---|---|
| `guardian.credentials` | Base64-encoded offline Guardian realm credential (`pathLen=2`, no renewal URL/token), used by unit, e2e, and system suites. |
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
