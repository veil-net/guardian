/**
 * Traveller's guardian-facing route, as a stub on the e2e network.
 *
 * Built from traveller's contract (`api/src/guardian/guardian.delegation.controller.ts`
 * and `GuardianDelegationResponseSchema`), never from traveller itself: no test
 * reaches the live API. `POST /guardians/:id/delegation` with
 * `Authorization: Bearer <id>.<secret>`, answered from `state.json` beside this
 * file, which the suite rewrites between cases:
 *
 *   { "status": 200, "delayMs": 0, "body": { chain, link, notAfter, severedAt, bootstrap } }
 *
 * Every request is appended to `requests.log` as one JSON line, so a case can
 * assert what guardian sent. The bearer is recorded as presented: it is a
 * throwaway minted for the run.
 *
 * As traveller does, a bearer that is malformed or names another guardian is a
 * 400 before the state is consulted, and so is a path id of any shape: traveller
 * routes every single segment and refuses it at the token's id check, so a
 * malformed id is a 400 there too, never a 404.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';

const DIR = process.env.STUB_DIR ?? '/stub';
const ROUTE = /^\/guardians\/([^/?]+)\/delegation$/;
const BEARER = /^Bearer ([A-Za-z0-9]{20})\.(\S+)$/;

const reply = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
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

    const route = ROUTE.exec(req.url ?? '');
    if (req.method !== 'POST' || !route) {
      return reply(res, 404, { statusCode: 404, message: 'Not Found' });
    }

    const bearer = BEARER.exec(req.headers.authorization ?? '');
    if (!bearer || bearer[1] !== route[1]) {
      return reply(res, 400, { statusCode: 400, message: 'Malformed bearer' });
    }

    const state = JSON.parse(readFileSync(`${DIR}/state.json`, 'utf8'));
    setTimeout(() => reply(res, state.status, state.body), state.delayMs ?? 0);
  },
).listen(443);
