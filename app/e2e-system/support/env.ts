import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * What ci/system/inside.sh hands the suite: the run's name, its private tree
 * (and the secrets setup.sh made in it), where the suite keeps state, the
 * network and image its machines use, and the conflux the run was given.
 */
function need(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: the system suite runs under ci/system/run.sh`)
  return value
}

export const RUN = need("SYSTEM_RUN")
export const TREE = need("SYSTEM_TREE")
export const STATE_FILE = need("SYSTEM_STATE")
export const NETWORK = need("SYSTEM_NETWORK")
export const MACHINE_IMAGE = need("SYSTEM_MACHINE_IMAGE")
/**
 * The conflux the run was given, the one the API image (setup.sh --conflux) and
 * the machines run: a spec asks it what it does itself, where that differs
 * between releases, rather than reading a version.
 */
export const CONFLUX = need("SYSTEM_CONFLUX")

/**
 * The guardian realm's pathLen, as the run's credential signs it: the CI tree's
 * (`ci/tree/README.md`, minted path-len 2). Its sub-realms are delegated one less.
 */
export const REALM_PATH_LEN = 2

export const HOST = "guardian.test"
export const BASE = `https://${HOST}`
export const SECRETS = join(TREE, "secrets")
/** The stack's CA, which machines are given and browsers are not (they ignore it). */
export const CA = join(SECRETS, "tls", "ca-public", "ca.crt")

/** A generated secret's contents. Never logged, never asserted on. */
export const secret = (name: string) => readFileSync(join(SECRETS, name), "utf8").trim()

/** `secrets/first-admin.env`: the first admin setup.sh made, and its temporary password. */
export function firstAdmin(): { username: string; password: string } {
  const lines = readFileSync(join(SECRETS, "first-admin.env"), "utf8").split("\n")
  const get = (key: string) => lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1) ?? ""
  return { username: get("FIRST_ADMIN_USERNAME"), password: get("FIRST_ADMIN_PASSWORD") }
}

/** A setting of the jurisdiction profile the run deployed (`profiles/<GUARDIAN_PROFILE>.env`). */
export function profileSetting(key: string): string {
  const read = (file: string, name: string) =>
    readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${name}=`))
      ?.slice(name.length + 1)
      .replace(/^"(.*)"$/, "$1") ?? ""
  return read(join(TREE, "profiles", `${read(join(SECRETS, ".env"), "GUARDIAN_PROFILE")}.env`), key)
}

/** A compose service's container in this run's stack. */
export const service = (name: string) => `${RUN}-${name}-1`
