import { execFile } from 'node:child_process';

/**
 * `conflux cert`, run as a child process: the one way this API makes, signs and
 * checks a certificate.
 *
 * **Why conflux, and why a process.** Every key, signature, digest, KDF and
 * cipher `conflux cert` uses is the Go Cryptographic Module's, in FIPS 140-3
 * mode, ML-DSA from the root to the leaf (conflux's docs/cert.md). Node's own
 * crypto is the OpenSSL it links, which signs no ML-DSA certificate this API
 * could vouch for. So this API does no X.509 itself: it hands conflux the files
 * of one operation in a private directory (`pki.workspace.ts`) and reads back
 * what conflux wrote and said. The conflux is the release this deployment runs
 * and hands its machines (`AnchorBinary`), so it is checked the way that release
 * is, and moves when it does.
 *
 * **What a child is given.** Arguments, never a secret: a passphrase travels in
 * the child's environment, named by `--passphrase-env`, which conflux reads and
 * no other process on the host can (a flag's value is in every `ps`). The
 * environment is built here from nothing, so none of this process's settings
 * reach conflux. Its working directory is the workspace, and its output is read
 * whole, bounded.
 *
 * **What its exit codes mean** (docs/cert.md, Exit codes): 0 done; 1 refused (a
 * file unreadable, a request whose signature fails, a certificate that would
 * outlive its issuer), which this answers with conflux's own words; 2 a usage
 * error, which is a fault here; 3 a check that ran and did not hold, which
 * `verify` and `probe` answer as a result, not an error; 70 not in FIPS 140-3
 * mode, which makes nothing.
 */

/** The child's environment variable a CA's key passphrase travels in. */
export const CA_PASSPHRASE_ENV = 'GUARDIAN_CA_PASSPHRASE';

/** And a PKCS#12 file's. */
export const P12_PASSPHRASE_ENV = 'GUARDIAN_P12_PASSPHRASE';

/** The most a command may print: a CRL of every serial a large CA revoked, as JSON. */
const MAX_OUTPUT = 8 * 1024 * 1024;

/** How long one command may take; a probe adds its own timeout to this. */
const COMMAND_TIMEOUT_MS = 30_000;

/** conflux's exit codes. */
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
const EXIT_CHECK_FAILED = 3;
const EXIT_NOT_FIPS = 70;

/** This conflux makes nothing: none here, one with no `cert`, or not in FIPS mode. */
export class CertToolUnavailable extends Error {
  readonly name = 'CertToolUnavailable';
}

/** conflux refused, and said why: an answer for the operator, not a fault. */
export class CertToolRefused extends Error {
  readonly name = 'CertToolRefused';
}

/** A key or a certificate's key, as conflux describes one. */
export interface KeyInfo {
  algorithm: string;
  class: 'pqc' | 'classical';
}

/** One object `conflux cert show --json` describes. */
export interface Shown {
  kind: string;
  subject?: string;
  issuer?: string;
  serial?: string;
  notBefore?: string;
  notAfter?: string;
  status?: string;
  key?: KeyInfo;
  keySHA256?: string;
  signature?: string;
  signatureClass?: string;
  ca?: boolean;
  pathLen?: number;
  keyUsage?: string[];
  extKeyUsage?: string[];
  dnsNames?: string[];
  ipAddresses?: string[];
  emailAddresses?: string[];
  uris?: string[];
  subjectKeyId?: string;
  authorityKeyId?: string;
  crlDistributionPoints?: string[];
  otherExtensions?: string[];
  crlNumber?: string;
  thisUpdate?: string;
  nextUpdate?: string;
  revoked?: { serial: string; revokedAt: string; reason: string }[];
  encryption?: string;
  sha256?: string;
}

/** One certificate of a chain that verified. */
export interface ChainLink {
  subject: string;
  serial: string;
  key: KeyInfo;
  signature: string;
  signatureClass: string;
  notAfter: string;
  root?: boolean;
}

/** What `verify --json` answers, and the chain part of a probe's. */
export interface Verified {
  valid: boolean;
  problem?: string;
  chain?: ChainLink[];
  revocation?: {
    subject: string;
    status: string;
    crl?: string;
    crlNumber?: string;
    reason?: string;
    revokedAt?: string;
  }[];
  notes?: string[];
  authentication?: 'pqc' | 'classical';
  purpose: string;
  name?: string;
  at: string;
}

/**
 * The certificate a server sent first, as a probe names and dates it: whether
 * or not its chain verified, so one from another CA, or one that has expired,
 * still says who issued it and when it runs out. Names as conflux writes a
 * distinguished name (`CN=…,O=…`), dates in UTC.
 */
export interface ProbedLeaf {
  subject: string;
  issuer: string;
  /** Colon-hex, as `ca list` writes one and a chain's links carry it. */
  serial: string;
  notBefore: string;
  notAfter: string;
}

/** What `probe --json` answers for a handshake that completed. */
export interface Probed {
  address: string;
  peer: string;
  serverName: string;
  version: string;
  cipher: string;
  group: string;
  groupClass: 'pqc' | 'hybrid' | 'classical';
  alpn?: string;
  signature: string;
  signatureExact: boolean;
  signatureClass: string;
  chain: Verified;
  presentedClass: string;
  /**
   * From conflux 1.1.0's release on (conflux `dev` since veil-net/conflux#34);
   * a conflux before it reports none, and its probe dates nothing.
   */
  leaf?: ProbedLeaf;
  unmet?: string[];
}

interface Ran {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** What a build's `cert ca help` came to, and whether the build gave it. */
interface Toolkit {
  answered: boolean;
  reason: string | null;
}

export interface RunOptions {
  /** The workspace: the child's working directory, and every path it is named. */
  cwd: string;
  /** Into the child's environment as `CA_PASSPHRASE_ENV`. */
  caPassphrase?: string;
  /** Into the child's environment as `P12_PASSPHRASE_ENV`. */
  p12Passphrase?: string;
  timeoutMs?: number;
  /** Exit 3 is an answer, for `verify` and `probe`. */
  checks?: boolean;
}

/**
 * The runner. `binary` is asked at every command, as `AnchorBinary` answers for
 * the daemons: the live release's linux build, so an update reaches the next
 * command; or null where this API runs no conflux.
 */
export class CertTool {
  private checked: { path: string; answer: Promise<Toolkit> } | null = null;

  constructor(private readonly binary: () => string | null) {}

  /**
   * Why this conflux cannot make certificates, or null when it can: asked once
   * per build, by its own `cert ca help`. A conflux before 1.1.0 has no `cert`
   * (it hands an unknown word to its anchorctl, which refuses it), and one built
   * without the Go Cryptographic Module answers 70. Kept only once the build
   * answered: a run that failed to start or was stopped says nothing of it,
   * and is tried again at the next ask rather than refusing until a restart.
   */
  async unavailable(): Promise<string | null> {
    const path = this.binary();
    if (!path) {
      return 'this API runs no conflux release (build it with a conflux channel, or set CONFLUX_BIN)';
    }
    let entry = this.checked;
    if (entry?.path !== path) {
      const probing = { path, answer: this.probeToolkit(path) };
      void probing.answer.then(({ answered }) => {
        if (!answered && this.checked === probing) this.checked = null;
      });
      this.checked = entry = probing;
    }
    return (await entry.answer).reason;
  }

  private async probeToolkit(path: string): Promise<Toolkit> {
    const ran = await spawn(path, ['cert', 'ca', 'help'], {
      cwd: '/',
      timeoutMs: 10_000,
    }).catch((error: Error) => error);
    if (ran instanceof Error) {
      return {
        answered: false,
        reason: `conflux failed to run: ${ran.message}`,
      };
    }
    if (ran.code === EXIT_NOT_FIPS) {
      return {
        answered: true,
        reason:
          'this conflux release does not run in FIPS 140-3 mode and cannot issue certificates',
      };
    }
    if (ran.code !== 0 || !ran.stdout.toString('utf8').includes('cert ca')) {
      return {
        answered: true,
        reason:
          'this conflux release has no certificate toolkit (conflux cert requires conflux 1.1.0 or later)',
      };
    }
    return { answered: true, reason: null };
  }

  /** Runs `conflux cert ARGS…`; stdout, or a refusal in conflux's words. */
  async run(args: string[], options: RunOptions): Promise<Buffer> {
    const ran = await this.exec(args, options);
    return ran.stdout;
  }

  /** As `run`, for a command that answers `--json`. */
  async json<T>(args: string[], options: RunOptions): Promise<T> {
    const out = await this.run([...args, '--json'], options);
    return JSON.parse(out.toString('utf8')) as T;
  }

  /** `show FILE… --json`: one description per object, in order. */
  show(files: string[], cwd: string): Promise<Shown[]> {
    return this.json<Shown[]>(['show', ...files], { cwd });
  }

  /** `verify`, whose "not valid" is an answer (exit 3). */
  verify(args: string[], cwd: string): Promise<Verified> {
    return this.json<Verified>(['verify', ...args], { cwd, checks: true });
  }

  /**
   * `probe`: what the handshake negotiated, or why there was none. A chain that
   * does not verify, or a requirement unmet, is an answer (exit 3); no handshake
   * at all (exit 1) is `CertToolRefused`, in conflux's words.
   */
  probe(args: string[], cwd: string, timeoutMs: number): Promise<Probed> {
    return this.json<Probed>(['probe', ...args], {
      cwd,
      checks: true,
      timeoutMs: COMMAND_TIMEOUT_MS + timeoutMs,
    });
  }

  private async exec(args: string[], options: RunOptions): Promise<Ran> {
    const reason = await this.unavailable();
    if (reason) throw new CertToolUnavailable(reason);
    const path = this.binary() as string;

    const ran = await spawn(path, ['cert', ...args], options);
    if (ran.code === 0) return ran;
    if (ran.code === EXIT_CHECK_FAILED && options.checks) return ran;

    const said = conflux(ran.stderr, options.cwd);
    switch (ran.code) {
      case EXIT_NOT_FIPS:
        throw new CertToolUnavailable(said);
      case EXIT_REFUSED:
      case EXIT_CHECK_FAILED:
        throw new CertToolRefused(said);
      case EXIT_USAGE:
        throw new Error(
          `conflux cert ${args[0]} refused its arguments: ${said}`,
        );
      default:
        throw new Error(`conflux cert ${args[0]} exited ${ran.code}: ${said}`);
    }
  }
}

/**
 * What conflux said, for an operator: its last `conflux:` line (or its last line),
 * with the workspace's path taken out, since nobody outside this process can use
 * it.
 */
export function conflux(stderr: string, cwd: string): string {
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const said =
    [...lines].reverse().find((l) => l.startsWith('conflux: ')) ??
    lines.at(-1) ??
    'conflux returned no output';
  return said
    .replace(/^conflux: /, '')
    .split(`${cwd}/`)
    .join('')
    .split(cwd)
    .join('.');
}

function spawn(
  path: string,
  args: string[],
  options: RunOptions,
): Promise<Ran> {
  // From nothing: no setting of this process reaches conflux, and a passphrase
  // reaches only the child that asked for it.
  const env: NodeJS.ProcessEnv = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: options.cwd,
    LANG: 'C.UTF-8',
    TZ: 'UTC',
  };
  if (options.caPassphrase) env[CA_PASSPHRASE_ENV] = options.caPassphrase;
  if (options.p12Passphrase) env[P12_PASSPHRASE_ENV] = options.p12Passphrase;

  return new Promise((resolve, reject) => {
    execFile(
      path,
      args,
      {
        cwd: options.cwd,
        env,
        encoding: 'buffer',
        maxBuffer: MAX_OUTPUT,
        timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const text = stderr.toString('utf8');
        if (!error) return resolve({ code: 0, stdout, stderr: text });
        const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
        if (typeof code === 'number') {
          return resolve({ code, stdout, stderr: text });
        }
        if (error.killed) {
          return reject(
            new Error(
              `conflux cert ${args[1] ?? ''} took longer than ${options.timeoutMs ?? COMMAND_TIMEOUT_MS} ms and was stopped`,
            ),
          );
        }
        reject(
          error instanceof Error ? error : new Error('conflux did not start'),
        );
      },
    );
  });
}
