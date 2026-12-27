/**
 * Traveller's guardian-facing route, as a stub on the e2e network.
 *
 * Built from traveller's contract (`api/src/guardian/guardian.delegation.controller.ts`
 * and `GuardianDelegationResponseSchema`), never from traveller itself: no test
 * reaches the live API. `POST /guardians/:id/delegation` with
 * `Authorization: Bearer <id>.<secret>`, answered from `state.json` beside this
 * file, which the suite rewrites between cases:
 *
 *   { "status": 200, "delayMs": 0, "body": { chain, link, notAfter, severedAt, bootstrap, fallbackPeers } }
 *
 * Every request is appended to `requests.log` as one JSON line, so a case can
 * assert what guardian sent. The bearer is recorded as presented: it is a
 * throwaway minted for the run.
 *
 * As traveller does (`parseRenewalToken` in its `api/src/auth/machine.token.ts`),
 * a bearer that is malformed or names another guardian is a 400 before the state
 * is consulted, in traveller's words and with Nest's body, and so is a path id of
 * any shape: traveller routes every single segment and refuses it at the token's
 * id check, so a malformed id is a 400 there too, never a 404.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';

const DIR = process.env.STUB_DIR ?? '/stub';
const ROUTE = /^\/guardians\/([^/?]+)\/delegation$/;
/** A guardian id as traveller draws one: a Firestore auto id. */
const GUARDIAN_ID = /^[A-Za-z0-9]{20}$/;
const MALFORMED = 'Expected `Authorization: Bearer <id>.<secret>`';
const ANOTHER = 'The token does not name this resource';
const SLASH_IN_PATH = 'A path segment is an id, and no id holds a slash';

const reply = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** Nest's body for a `BadRequestException`, as traveller answers one. */
const badRequest = (res, message) =>
  reply(res, 400, { message, error: 'Bad Request', statusCode: 400 });

/**
 * The guardian id a header's token names, or null when it is malformed: the
 * scheme in any case, the id up to the first dot.
 */
const tokenId = (header) => {
  const [scheme, value] = (header ?? '').split(/\s+/);
  const token = /^bearer$/i.test(scheme ?? '') && value ? value : '';
  const dot = token.indexOf('.');
  const id = token.slice(0, dot);

  return dot > 0 && dot !== token.length - 1 && GUARDIAN_ID.test(id)
    ? id
    : null;
};

createServer(
  {
    key: readFileSync(`${DIR}/tls.key`),
    cert: readFileSync(`${DIR}/tls.crt`),
  },
  (req, res) => {
    appendFileSync(
      `${DIR}/requests.log`,
      `${JSON.stringify({ method: req.method, path: req.url, authorization: req.headers.authorization ?? null })}\n`,
    );

    const rawUrl = req.url ?? '';
    const pathname = rawUrl.split('?', 1)[0];
    if (/%2f|%5c/i.test(pathname)) return badRequest(res, SLASH_IN_PATH);
    const route = ROUTE.exec(pathname);
    if (req.method !== 'POST' || !route) {
      return reply(res, 404, { statusCode: 404, message: 'Not Found' });
    }

    const id = tokenId(req.headers.authorization);
    if (!id) return badRequest(res, MALFORMED);
    if (id !== route[1]) return badRequest(res, ANOTHER);

    const state = JSON.parse(readFileSync(`${DIR}/state.json`, 'utf8'));
    setTimeout(() => reply(res, state.status, state.body), state.delayMs ?? 0);
  },
).listen(443);
