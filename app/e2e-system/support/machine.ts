import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { docker, eventually, must } from "./docker"
import { BASE, CA, MACHINE_IMAGE, NETWORK, RUN } from "./env"

/**
 * A route into the anchor's TUN, as `ip route get` prints it. anchor names its
 * TUN after itself (`anchor` and its short ID), and a machine runs one anchor.
 */
export const INTO_TUN = /\bdev anchor[a-z0-9]+\b/

/** What `conflux status` says about the anchor on a machine. */
export interface AnchorStatus {
  anchorId: string
  overlay6: string
  ipv4: string | null
}

/**
 * One machine: a container running systemd and conflux, on the run's `outside`
 * network under its own name -- which is how genesis nodes' public addresses
 * (`genesis-1:4700`) resolve, for the other machines and for the admin nodes.
 *
 * NET_ADMIN and /dev/net/tun because the anchor runs a real TUN; systemd
 * because a restart is a reboot and conflux must come back by itself; and
 * SYS_ADMIN because conflux's unit (1.2.0 on) asks systemd for its sandbox --
 * a /tmp of its own, home read-only, the hostname out of reach -- which systemd
 * sets up with it, and fails the start without (status 217/USER, "Failed to
 * keep CAP_SYS_ADMIN"). A namespace the container's own confinement refuses,
 * systemd skips, as on any containerised host.
 */
export class Machine {
  readonly container: string

  constructor(readonly name: string) {
    this.container = `${RUN}-m-${name}`
  }

  /**
   * Starts it, trusting the stack's CA unless told not to, as an operator would
   * install it. `forwarding` is a machine that may be told to serve networks:
   * anchor turns forwarding on for a router, and a container's /proc/sys is
   * read-only, so it is on from the start -- anchor leaves a sysctl that
   * already reads what it wants alone.
   */
  async start(opts: { trustCa?: boolean; forwarding?: boolean } = {}): Promise<this> {
    docker(["rm", "-f", this.container])
    must([
      "run", "-d", "--name", this.container, "--hostname", this.name,
      "--label", `guardian-system.run=${RUN}`, "--label", `guardian-system.machine=${this.name}`,
      "--network", NETWORK, "--network-alias", this.name,
      "--cap-add", "NET_ADMIN", "--cap-add", "SYS_ADMIN", "--device", "/dev/net/tun",
      ...(opts.forwarding ? ["--sysctl", "net.ipv4.ip_forward=1", "--sysctl", "net.ipv6.conf.all.forwarding=1"] : []),
      "--tmpfs", "/run:exec", "--tmpfs", "/run/lock",
      "--volume", "/sys/fs/cgroup:/sys/fs/cgroup:rw", "--cgroupns", "host",
      MACHINE_IMAGE,
    ])
    await this.booted()
    if (opts.trustCa !== false) this.trustCa()
    return this
  }

  async booted(): Promise<void> {
    await eventually(`${this.name} booted`, () => {
      const r = this.run(["systemctl", "is-system-running"])
      return /running|degraded/.test(r.out)
    }, 90_000, 1_000)
  }

  trustCa(): void {
    must(["cp", CA, `${this.container}:/usr/local/share/ca-certificates/guardian-ca.crt`])
    this.must(["update-ca-certificates"])
  }

  run(cmd: string[], opts?: { input?: string; timeoutMs?: number }) {
    return docker(["exec", ...(opts?.input !== undefined ? ["-i"] : []), this.container, ...cmd], opts)
  }

  must(cmd: string[], opts?: { input?: string; timeoutMs?: number }): string {
    const r = this.run(cmd, opts)
    if (r.code !== 0) throw new Error(`${this.name}: \`${cmd.join(" ")}\` exited ${r.code}:\n${r.out}`)
    return r.out
  }

  /**
   * The operator's two commands, with the manifest written to a 0600 file only
   * for as long as `docker cp` needs it and removed from the machine after. A
   * machine's renews against the stack (`--api`); an operator's control
   * manifest renews against nothing and is enrolled as the console says, with
   * `up`'s flags as given.
   */
  enrol(manifest: string, opts: { api?: string | null; up?: string[] } = {}): void {
    const api = opts.api === undefined ? BASE : opts.api
    const dir = mkdtempSync(join(tmpdir(), "manifest-"))
    const file = join(dir, "manifest.b64")
    try {
      writeFileSync(file, manifest, { mode: 0o600 })
      must(["cp", file, `${this.container}:/tmp/manifest.b64`])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    try {
      this.must(["conflux", "enrol", "--manifest", "/tmp/manifest.b64", ...(api ? ["--api", api] : [])], { timeoutMs: 120_000 })
    } finally {
      this.run(["rm", "-f", "/tmp/manifest.b64"])
    }
    this.must(["conflux", "up", ...(opts.up ?? [])], { timeoutMs: 180_000 })
  }

  /** What the anchor says about itself, once it is up. */
  status(): AnchorStatus | null {
    const out = this.run(["conflux", "status"]).out
    const anchorId = out.match(/^\s+anchor\s+(anchor[a-z0-9]+)/m)?.[1]
    const overlay6 = out.match(/^\s+overlay\s+([0-9a-f:]+)\//m)?.[1]
    if (!anchorId || !overlay6) return null
    return { anchorId, overlay6, ipv4: out.match(/^\s+ipv4\s+(\d+\.\d+\.\d+\.\d+)/m)?.[1] ?? null }
  }

  async up(): Promise<AnchorStatus> {
    return eventually(`${this.name}'s anchor up`, () => this.status(), 120_000)
  }

  /**
   * The services it plays, bound to its overlay address alone, and the targets
   * it sends traffic to (ci/system/machine/).
   */
  serve(bind: string, units: string[], targets: string[] = []): void {
    this.must(["sh", "-c", "cat > /etc/guardian-system/machine.env"], {
      input: `BIND=${bind}\nTARGETS=${targets.join(" ")}\n`,
    })
    this.must(["sh", "-c", `echo ${this.name} > /srv/www/index.html`])
    if (units.length) this.must(["systemctl", "enable", "--now", ...units.map((u) => `guardian-${u}.service`)])
  }

  /** `docker restart`, which for a systemd machine is a reboot. */
  async reboot(): Promise<void> {
    must(["restart", "-t", "20", this.container], { timeoutMs: 120_000 })
    await this.booted()
  }

  remove(): void {
    docker(["rm", "-f", this.container])
  }
}
