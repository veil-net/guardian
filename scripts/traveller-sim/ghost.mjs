/**
 * A stand-in for `ghost`, the traveller's own auth service.
 *
 * Answers the `womb` account's callout so a guardian's leaf node can attach.
 * Deliberately minimal: the real one resolves `<guardian>.<credential>.<secret>`
 * against Firestore and refuses a revoked node, which is not what this test is
 * about — everything cryptographic is real, and the decision is stubbed.
 *
 * It exists because the architecture claim under test is that a conflux node on
 * the leaf and one at the traveller share a fabric, and nothing bridges those
 * two until a leaf is admitted.
 */
import { createRequire } from 'node:module';

export async function startGhost({ apiDir, url, ca, credsFile, keys }) {
  const require = createRequire(`${apiDir}/`);
  const { connect, credsAuthenticator } = require('@nats-io/transport-node');
  const { decode, encodeAuthorizationResponse, encodeUser, fromSeed } =
    require('@nats-io/jwt');
  const { fromCurveSeed } = require('@nats-io/nkeys');
  const { readFileSync } = require('node:fs');

  const signing = fromSeed(new TextEncoder().encode(keys.wombSigningSeed));
  const leafSigning = fromSeed(new TextEncoder().encode(keys.leafSigningSeed));
  const xkey = fromCurveSeed(new TextEncoder().encode(keys.wombXkeySeed));

  const nc = await connect({
    servers: url,
    authenticator: credsAuthenticator(readFileSync(credsFile)),
    tls: { ca },
    name: 'ghost',
    timeout: 5_000,
  });

  const sub = nc.subscribe('$SYS.REQ.USER.AUTH');
  void (async () => {
    for await (const msg of sub) {
      try {
        const serverXkey = msg.headers?.get('Nats-Server-Xkey');
        const plain = serverXkey ? xkey.open(msg.data, serverXkey) : msg.data;
        if (!plain) continue;

        const request = decode(new TextDecoder().decode(plain)).nats;
        const token = request.connect_opts.auth_token ?? '';
        // The shape is checked; which node it names is Firestore's business.
        if (token.split('.').length !== 3) continue;

        // Signed by a key the guardian account names, so the connection is
        // pinned to that account. Leaf only — a node credential has no business
        // working as a client.
        const jwt = await encodeUser(
          'e2e-node',
          request.user_nkey,
          leafSigning,
          {
            issuer_account: keys.guardianAccount,
            allowed_connection_types: ['LEAFNODE', 'LEAFNODE_WS'],
            bearer_token: false,
            pub: { allow: ['>'] },
            sub: { allow: ['>'] },
          },
          { exp: Math.floor(Date.now() / 1000) + 300 },
        );

        const response = await encodeAuthorizationResponse(
          request.user_nkey,
          request.server_id.id,
          signing,
          { jwt, issuer_account: keys.wombAccount },
          {},
        );

        const encoded = new TextEncoder().encode(response);
        msg.respond(serverXkey ? xkey.seal(encoded, serverXkey) : encoded);
      } catch {
        // Silence is the protocol: a refusal times the caller out.
      }
    }
  })();

  return nc;
}
