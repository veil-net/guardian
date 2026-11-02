#!/usr/bin/env node
/**
 * Stages a conflux release, checks it, and lays it out: the image build's conflux
 * stage. The API's updater does the same at run time, through the very same module
 * (src/conflux/conflux.release.ts), which Node runs here directly, its types
 * stripped.
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/conflux.mjs \
 *     stage --channel dev-latest --out DIR [--only conflux-linux-amd64] [--sums FILE]
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/conflux.mjs \
 *     stage-local --from FILE|DIR --out DIR
 *
 * stage        the newest release of a channel, from GitHub.
 *   --channel  `latest` or `dev-latest`.
 *   --only     comma-separated asset names; the linux build is always fetched.
 *   --sums     a SHA256SUMS fetched beforehand (the image build's cache key): refused
 *              unless it is byte for byte the one this release lists, so a tag
 *              republished in between fails the build rather than mixing two releases.
 *
 * stage-local  a conflux handed over (setup.sh --conflux), for CI and for an install
 *              with no way out to GitHub. Nothing is fetched.
 *   --from     one build, taken as conflux-linux-amd64, or a directory laid out as a
 *              release is: SHA256SUMS and the builds it lists.
 *
 * --out        a directory that must not exist yet; it ends holding the builds, the
 *              pair the linux build carries, and release.json, written last.
 *
 * CONFLUX_API and CONFLUX_DOWNLOADS point stage at a stand-in, and GITHUB_TOKEN, when
 * set, is sent to the API alone (against its rate limit).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  fetchReleaseDocument,
  isChannel,
  stageLocal,
  stageRelease,
} from '../src/conflux/conflux.release.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    channel: { type: 'string' },
    from: { type: 'string' },
    out: { type: 'string' },
    only: { type: 'string' },
    sums: { type: 'string' },
  },
});

const fail = (message) => {
  console.error(`conflux: ${message}`);
  process.exit(1);
};
// A refusal's detail is what the build answered: worth having in a build log.
const refused = (error) =>
  fail(
    error.detail ? `${error.message}: ${error.detail.trim()}` : error.message,
  );

const command = positionals[0];
if (command !== 'stage' && command !== 'stage-local') {
  fail(
    'usage: conflux.mjs stage --channel C --out DIR | stage-local --from PATH --out DIR',
  );
}
if (!values.out) fail('--out is required');

if (command === 'stage-local') {
  if (!values.from)
    fail('stage-local wants --from, a conflux build or a release directory');
  const release = await stageLocal({
    from: values.from,
    dir: values.out,
  }).catch(refused);
  console.log(
    `conflux local (${release.commit.slice(0, 12) || 'no commit named'}): ` +
      `${release.assets.length} builds, anchord ${release.anchordSha256}`,
  );
  process.exit(0);
}

if (!isChannel(values.channel))
  fail(`--channel must be latest or dev-latest, not ${values.channel}`);

const fetched = await fetchReleaseDocument({
  channel: values.channel,
  api: process.env.CONFLUX_API || undefined,
  token: process.env.GITHUB_TOKEN || undefined,
});
if (fetched.status !== 'found')
  fail('the release document came back unchanged with no etag sent');

const release = await stageRelease({
  doc: fetched.doc,
  channel: values.channel,
  dir: values.out,
  downloads: process.env.CONFLUX_DOWNLOADS || undefined,
  only: values.only ? values.only.split(',').filter(Boolean) : undefined,
}).catch(refused);

if (values.sums) {
  const staged = readFileSync(join(values.out, 'SHA256SUMS'));
  if (!staged.equals(readFileSync(values.sums))) {
    fail(
      `${values.sums} is not the SHA256SUMS of conflux ${release.tag} ${release.id}: the tag moved, build again`,
    );
  }
}

console.log(
  `conflux ${release.tag} (${release.commit.slice(0, 12)}, release ${release.id}): ` +
    `${release.assets.length} builds, anchord ${release.anchordSha256}`,
);
