# The CI tree

A realm tree that exists for guardian's tests and nothing else: a genesis, a parent realm
beneath it, and this guardian's realm beneath that, the same shape a deployment's credential
has under traveller (genesis, the realm it was delegated from, its own). Minted with anchor's
own `anchoradmin` on 2026-11-02, delegated until 2036-11-01.

**Nothing real trusts it.** Every `anchord` anchor publishes, and every conflux, is pinned to
the production genesis (`latest`) or the dev genesis (`dev-latest`), and refuses to start or
sign under any other. The only binaries that accept this tree are the ones CI builds from
anchor's source at the commit `api/proto/anchor.lock.json` names, pinned to `genesis.pin`
here. So its private keys are committed on purpose: they are test fixtures, and holding them
admits nobody to anything.

| File | What |
|---|---|
| `guardian.credentials` | the guardian realm credential, base64 of guardian's realm manifest: offline (no renewal pair), path-len 2. What the unit and system suites run on. |
| `genesis.pin` | the genesis realm id, which CI compiles into the pair it builds (`make release GENESIS_DIR=ci/tree`). |
| `genesis.pub`, `genesis.key` | the genesis root. |
| `parent.pub`, `parent.key`, `parent.chain` | the realm guardian's is delegated from, path-len 3, for minting another guardian realm. |

To mint a replacement guardian realm from it, with an unpinned build of anchor and a daemon
started for the purpose (anchor's Makefile, `$(GENESIS_PIN_FILE)`, shows how):

```console
$ anchoradmin root -out guardian.key > guardian.pub
$ anchoradmin delegate -root ci/tree/parent.key -chain ci/tree/parent.chain \
      -subject guardian.pub -path-len 2 -not-after 2036-11-01T00:00:00Z -out guardian.chain
```

then assemble `guardian.credentials` as traveller would: `formatVersion` 1, `kind` `realm`,
`genesis` the hex of `genesis.pub`, `parent` the parent's realm id, `pub` the hex of
`guardian.pub`, `key` the hex of the 64-byte seed in `guardian.key` (bytes 11 to 75 of an
unencrypted key file), `chain` the base64 of `guardian.chain`, `notAfter`, `issuedAt`, and no
`renewalUrl` or `renewalToken`.
