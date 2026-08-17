/**
 * Mints a throwaway VEILNET traveller, and the guardian credential it would issue.
 *
 * Everything the real traveller signs, signed here the same way: an operator, a
 * system account, the global `womb` account guardian *nodes* authenticate
 * through, a guardian account, and the per-guardian paracausal account conflux
 * nodes authenticate through. The output is two nats-server configs, the creds
 * each side needs, and a `formatVersion: 2` guardian credential.
 *
 * It exists so the architecture can be verified rather than reasoned about —
 * specifically the one claim no single-server test can reach: that a conflux
 * node on the guardian's own leaf node and one connected straight to the
 * traveller are on the same fabric.
 *
 * Mirrors traveller/api/src/guardian/guardian.service.ts. Where the two differ,
 * that file is right and this is a bug.
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const [OUT, API_DIR] = process.argv.slice(2);
const require = createRequire(`${API_DIR}/`);
const {
  createAccount, createCurve, createOperator, createUser,
} = require('@nats-io/nkeys');
const {
  encodeAccount, encodeOperator, encodeUser, fmtCreds, newScopedSigner,
} = require('@nats-io/jwt');

const seed = (kp) => new TextDecoder().decode(kp.getSeed());
const creds = async (name, kp, signer, claims) =>
  new TextDecoder().decode(
    await fmtCreds(await encodeUser(name, kp.getPublicKey(), signer, claims, {}), kp),
  );

const UNLIMITED = {
  conn: -1, leaf: -1, subs: -1, payload: -1, data: -1,
  imports: -1, exports: -1, wildcards: true, disallow_bearer: false,
};

const op = createOperator();
const sys = createAccount();
const sysUser = createUser();

// --- womb: the account guardian NODES present a credential for ---------------
const womb = createAccount();
const wombSigning = createAccount();
const wombXkey = createCurve();
const ghostUser = createUser();   // the auth service — exempt from its own callout
const nodeUser = createUser();    // what a guardian node presents; grants nothing

// --- the guardian's own account ---------------------------------------------
const guardian = createAccount();
const leafSigning = createAccount();    // ghost signs leaf users with this
const clientSigning = createAccount();  // transmat signs conflux users with this

// --- paracausal: the account conflux NODES present a credential for ----------
const para = createAccount();
const paraSigning = createAccount();
const paraXkey = createCurve();
const transmatUser = createUser();  // the guardian's auth service
const confluxUser = createUser();   // what a conflux node presents; grants nothing

const sysJwt = await encodeAccount('SYS', sys.getPublicKey(), {}, { signer: op });
const operatorJwt = await encodeOperator('VEILNET', op, {
  system_account: sys.getPublicKey(),
});

const wombJwt = await encodeAccount('womb', womb.getPublicKey(), {
  signing_keys: [wombSigning.getPublicKey()],
  authorization: {
    auth_users: [ghostUser.getPublicKey()],
    allowed_accounts: [guardian.getPublicKey()],
    xkey: wombXkey.getPublicKey(),
  },
  limits: UNLIMITED,
}, { signer: op });

const guardianJwt = await encodeAccount('guardian-e2e', guardian.getPublicKey(), {
  signing_keys: [
    leafSigning.getPublicKey(),
    // Scoped, exactly as traveller registers it: the template governs, and a
    // user JWT carrying its own permissions is refused outright.
    newScopedSigner(clientSigning.getPublicKey(), 'guardian-client', {
      pub: { allow: ['>'] },
      sub: { allow: ['>'] },
      allowed_connection_types: ['STANDARD', 'WEBSOCKET'],
      bearer_token: false,
    }),
  ],
  limits: UNLIMITED,
}, { signer: op });

const paraJwt = await encodeAccount('guardian-e2e-paracausal', para.getPublicKey(), {
  signing_keys: [paraSigning.getPublicKey()],
  authorization: {
    auth_users: [transmatUser.getPublicKey()],
    allowed_accounts: [guardian.getPublicKey()],
    xkey: paraXkey.getPublicKey(),
  },
  limits: { ...UNLIMITED, leaf: 0 },
}, { signer: op });

// --- the traveller's own config ---------------------------------------------
writeFileSync(`${OUT}/traveller.conf`, `
server_name: traveller
listen: 0.0.0.0:4222
monitor_port: 8222

operator: ${operatorJwt}
system_account: ${sys.getPublicKey()}

resolver: MEMORY
resolver_preload: {
  ${sys.getPublicKey()}: ${sysJwt}
  ${womb.getPublicKey()}: ${wombJwt}
  ${guardian.getPublicKey()}: ${guardianJwt}
  ${para.getPublicKey()}: ${paraJwt}
}

tls {
  cert_file: "/etc/nats/tls/server.crt"
  key_file:  "/etc/nats/tls/server.key"
}

leafnodes {
  listen: 0.0.0.0:7422
  tls {
    cert_file: "/etc/nats/tls/server.crt"
    key_file:  "/etc/nats/tls/server.key"
  }
}
`);

// --- what each side is handed ------------------------------------------------
const files = {
  'sys.creds': await creds('sys', sysUser, sys, {}),
  'ghost.creds': await creds('ghost', ghostUser, wombSigning, {
    issuer_account: womb.getPublicKey(),
  }),
  'transmat.creds': await creds('transmat', transmatUser, paraSigning, {
    issuer_account: para.getPublicKey(),
  }),
  'node.creds': await creds('e2e-node', nodeUser, wombSigning, {
    issuer_account: womb.getPublicKey(),
  }),
  'conflux.creds': await creds('conflux', confluxUser, paraSigning, {
    issuer_account: para.getPublicKey(),
  }),
};
for (const [name, body] of Object.entries(files)) writeFileSync(`${OUT}/${name}`, body);

writeFileSync(`${OUT}/keys.json`, JSON.stringify({
  ghost: {
    wombSigningSeed: seed(wombSigning),
    wombXkeySeed: seed(wombXkey),
    wombAccount: womb.getPublicKey(),
    leafSigningSeed: seed(leafSigning),
    guardianAccount: guardian.getPublicKey(),
  },
}, null, 2));

// --- the guardian credential the traveller would have issued ---------------------
//
// The node token is `<guardian>.<credential>.<secret>`; this ghost accepts any
// well-formed one, since the real check is a Firestore read we are not
// simulating. Everything cryptographic is real.
const NODE_TOKEN = 'e2e.cred1.secret';
const CA = process.env.TRAVELLER_CA ?? '';

writeFileSync(`${OUT}/guardian-local.conf`, `
server_name: e2e-node
listen: 0.0.0.0:4222
monitor_port: 8222

accounts {
    TRANSMAT { users = [ { user: transmat, password: "localpw" } ] }
    CONFLUX {}
}

authorization {
    timeout: 3
    auth_callout {
        issuer: ${paraSigning.getPublicKey()}
        account: TRANSMAT
        auth_users: [ transmat ]
    }
}

leafnodes {
    remotes = [
        {
            urls: [ "tls://${NODE_TOKEN}@traveller:7422" ]
            credentials: "/etc/nats/veilnet.creds"
            account: "CONFLUX"
            tls { ca_file: "/etc/nats/veilnet-ca.pem" }
        }
    ]
}
`);

writeFileSync(`${OUT}/credential.json`, JSON.stringify({
  formatVersion: 2,
  guardian: {
    id: 'e2e', name: 'E2E', accountPublicKey: guardian.getPublicKey(), tier: 'relay',
  },
  node: {
    nodeId: 'cred1', name: 'e2e-node', token: NODE_TOKEN,
    creds: files['node.creds'],
  },
  server: {
    leafUrl: 'tls://traveller:7422',
    credsPath: '/etc/nats/veilnet.creds',
    ca: CA,
    caPath: '/etc/nats/veilnet-ca.pem',
    config: '(rendered separately for this test)\naccounts {\n  CONFLUX {}\n}',
  },
  conflux: {
    entryAccountPublicKey: para.getPublicKey(),
    serviceCreds: files['transmat.creds'],
    responseSigningSeed: seed(paraSigning),
    xkeySeed: seed(paraXkey),
    localPassword: 'localpw',
    clientEntryCreds: files['conflux.creds'],
  },
  clientSigningKey: {
    publicKey: clientSigning.getPublicKey(), seed: seed(clientSigning),
  },
  issuedAt: new Date().toISOString(),
}, null, 2));

console.log('minted a traveller, a guardian account, and the credential it would issue');
