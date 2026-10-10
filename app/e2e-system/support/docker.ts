import { spawnSync } from "node:child_process"

/** One docker CLI call, through the host's socket. Never throws; the caller decides. */
export function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}): { code: number; out: string } {
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    input: opts.input,
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }
}

export function must(args: string[], opts?: { input?: string; timeoutMs?: number }): string {
  const r = docker(args, opts)
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 3).join(" ")} … exited ${r.code}:\n${r.out}`)
  return r.out
}

/** Polls `probe` until it returns something truthy, or fails with the last reason. */
export async function eventually<T>(what: string, probe: () => T | Promise<T>, timeoutMs: number, everyMs = 2_000): Promise<NonNullable<T>> {
  const until = Date.now() + timeoutMs
  let last: unknown
  for (;;) {
    try {
      const v = await probe()
      if (v) return v as NonNullable<T>
      last = v
    } catch (error) {
      last = error
    }
    if (Date.now() > until) {
      throw new Error(`${what}: not within ${Math.round(timeoutMs / 1000)}s. Last: ${last instanceof Error ? last.message : String(last)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, everyMs))
  }
}
