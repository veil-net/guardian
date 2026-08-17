/**
 * Conflux node credentials — everything one machine needs to reach the fabric,
 * in one base64 artifact.
 *
 * Named credentials rather than a credential, and the distinction is worth keeping:
 * the **guardian credential** is what the traveller issues this deployment, once,
 * and it enrols the whole guardian. These are what this deployment issues a
 * client machine, and they admit exactly that machine.
 *
 * **A conflux node calls no API.** It is handed this at enrolment, connects to
 * NATS with what is inside, and asks for anything further over NATS itself.
 * That is the whole point of the shape: the only thing a client has to be given
 * out of band is a way to open one authenticated connection, and everything
 * else can then travel over that connection where it is already protected.
 *
 * **One per node, not one per conflux.** Many nodes may hold the same address,
 * and each has its own token, its own NATS user and its own subject — so these
 * identify a machine, and revoking them costs that machine alone.
 *
 * ## Two versions, because there are two ways in
 *
 * ```
 * kind: 'guardian'   ──▶ this deployment's own leaf node
 * kind: 'traveller'  ──▶ the traveller, directly
 * ```
 *
 * Both land in the **same NATS account**, so a client using either is on the
 * same fabric as one using the other, and the token is the same token. What
 * differs is what the server on the far end will accept, and the two are not
 * interchangeable:
 *
 * | | `guardian` | `traveller` |
 * | --- | --- | --- |
 * | server mode | config | operator |
 * | `creds` | **null** — there are no account JWTs to present | the conflux's own user |
 * | `ca` | null — the local listener is plaintext | required; the listener is TLS |
 * | identity | the token alone | the token **and** the credential |
 *
 * Presenting the traveller credential's creds to the local node fails, and
 * connecting to the traveller without them never reaches the callout. Hence
 * `kind`: a client should not have to infer which artifact it is holding.
 *
 * ## What is deliberately absent
 *
 * **ICE servers.** A TURN credential expires within the hour and this credential is
 * issued once, so baking one in would hand out a credential that is dead before
 * most clients first use it. Anything with a lifetime shorter than the credential's
 * belongs on the connection, not in the artifact.
 *
 * **Everything else a conflux eventually wants** — peers, routes, policy. Those
 * are a request over NATS against a schema, once connected. The subjects below
 * are what that conversation happens on, and `inboxPrefix` is what makes the
 * request/reply half of it work.
 */

export type ConfluxNodeCredentialsKind = 'guardian' | 'traveller';

export interface ConfluxNodeCredentials {
  /**
   * Bumped whenever a field changes meaning or disappears, so a conflux running
   * an older build refuses a credential it would misread rather than connecting
   * half-configured.
   */
  formatVersion: 1;

  /** Which of the two ways in this artifact describes. */
  kind: ConfluxNodeCredentialsKind;

  guardian: {
    /** Also the NATS account name at the traveller. */
    id: string;
    name: string;
  };

  realm: {
    id: string;
    name: string;
    /** The realm's whole range, so a client knows its own network mask. */
    cidr: string;
    /**
     * The realm's shared secret, base64 of 32 bytes.
     *
     * **The same value for every node in the realm**, which is the point: it is
     * what they encrypt message headers to each other with. Held sealed in the
     * database and unsealed only here.
     *
     * It is a group key, not an identity — it says nothing about which node
     * holds it and cannot authenticate one. Revoking a node does not change it,
     * so a leaked copy is a realm-wide event: the remedy is a new realm, since
     * the value is baked into credentials that are issued once.
     */
    secret: string;
  };

  /**
   * The address this node holds, and the conflux that owns it.
   *
   * **Shared with the node's siblings.** An address belongs to a conflux, and a
   * conflux may be run by several machines — so two credentials can name the same
   * address and differ only in `node`. Nothing at the NATS layer is shared
   * between them: the address is what the overlay routes on, not a subject.
   */
  conflux: {
    id: string;
    name: string;
    address: string;
  };

  /** This machine. Its id is what its subject and its inbox are built from. */
  node: {
    id: string;
    name: string;
  };

  nats: {
    /**
     * Where to connect. A list because a deployment may publish more than one
     * endpoint for the same server, not because these are alternatives to each
     * other — every entry here reaches the same fabric.
     */
    servers: string[];

    /**
     * The subjects this conflux may use, and the inbox prefix it must set.
     *
     * Carried rather than derived, so a client never has to reconstruct a
     * subject from ids and get the separator or the order wrong. What is here
     * is exactly what the guardian permitted — the two are built from one
     * definition, so a client that uses these cannot be refused for using the
     * wrong subject.
     */
    subjects: {
      /** The realm's own subject. Publish here to reach every node in it. */
      realm: string;
      /** This node's own subject. Peers publish here; only this machine receives. */
      node: string;
      /** Publish here to reach a peer — append its node id. */
      nodePrefix: string;
      /**
       * **The client must set this as its inbox prefix.**
       *
       * NATS defaults to the shared `_INBOX.>`, which this conflux is not
       * permitted to subscribe to — so a client left on the default would have
       * every request it makes time out waiting for a reply it was never
       * allowed to receive. Scoping the inbox is also what stops one conflux
       * reading another's replies.
       */
      inboxPrefix: string;
    };

    /**
     * `<conflux id>.<secret>`, presented in the connect options as the auth
     * token. This is what the guardian's own auth service resolves, on either
     * path, and revoking the conflux is what stops it being resolvable.
     */
    token: string;

    /**
     * This node's own NATS user, in `.creds` form. Null on the `guardian` kind,
     * which is config mode and has no account JWTs to present.
     *
     * **Unique to this node**, not to its conflux and not shared with its
     * siblings. It grants nothing on its own — it names no realm and carries no
     * permissions — but the traveller proves possession of its seed before the
     * callout is ever asked, so the guardian can insist the connection be the
     * one it minted this for. That is what makes the token a second factor
     * rather than the only one.
     */
    creds: string | null;

    /**
     * The traveller's TLS CA, PEM. Null on the `guardian` kind, whose listener
     * is plaintext on the deployment's own network.
     *
     * Public material: a trust anchor, not a secret. It travels in the credential
     * because an anchor fetched over an unverified channel is not an anchor.
     */
    ca: string | null;
  };

  /**
   * Where to find peers behind NAT.
   *
   * **STUN only, and no TURN.** A TURN credential expires within the hour while
   * these are issued once, so one baked in here would be dead before most
   * clients first used it. A STUN binding request needs no credential at all,
   * which is why it can travel in the artifact — and it is the part that
   * matters, since relaying is the fallback rather than the path.
   *
   * The two kinds get different answers because they describe two positions: a
   * node on this deployment's own leaf node is inside the deployment and uses
   * its coturn, while one reaching the traveller is out on the internet and
   * uses a public resolver.
   *
   * Empty is valid and means the client should fall back to whatever it
   * ordinarily would — an air-gapped deployment that will not talk to a third
   * party sets the traveller list to nothing on purpose.
   */
  ice: {
    stun: string[];
  };

  issuedAt: string;
}

/**
 * Base64 of the JSON, matching the guardian credential's packaging.
 *
 * **Packaging, not protection.** Decoded, this is a plaintext credential — the
 * artifact deserves the handling a private key would get, and the encoding buys
 * only that it survives a copy-paste, an environment variable, or a QR code
 * without anything mangling it.
 */
export function encodeConfluxNodeCredentials(
  credential: ConfluxNodeCredentials,
): string {
  return Buffer.from(JSON.stringify(credential), 'utf8').toString('base64');
}

/** The inverse, for tests and for an operator inspecting what was issued. */
export function decodeConfluxNodeCredentials(
  encoded: string,
): ConfluxNodeCredentials {
  return JSON.parse(
    Buffer.from(encoded, 'base64').toString('utf8'),
  ) as ConfluxNodeCredentials;
}
