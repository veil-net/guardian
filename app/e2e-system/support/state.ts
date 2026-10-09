import { readFileSync, writeFileSync } from "node:fs"

import { STATE_FILE } from "./env"

/**
 * What one spec leaves for the next: the people made and how they sign in, the
 * overlay realms and the nodes. 0600, in the run's own work directory, and
 * redacted out of every log (ci/system/redact.py). Never a manifest.
 */
export interface Person {
  username: string
  password: string
  /** The TOTP secret enrolled at the first sign-in, base32. */
  totp?: string
  /** The last 30-second step a code was used for: Keycloak refuses a code twice. */
  step?: number
  id?: string
  role?: string | null
  /** A signed-in browser session, kept so the next spec need not sign in again. */
  storage?: string
}

export interface NodeRecord {
  id: string
  realmId: string
  realm: string
  address: string | null
  anchorId: string
  publicAddr?: string | null
}

export interface State {
  people: Record<string, Person>
  realms: Record<string, string>
  nodes: Record<string, NodeRecord>
}

export function load(): State {
  const raw = JSON.parse(readFileSync(STATE_FILE, "utf8")) as Partial<State>
  return { people: raw.people ?? {}, realms: raw.realms ?? {}, nodes: raw.nodes ?? {} }
}

export function save(change: (state: State) => void): State {
  const state = load()
  change(state)
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 })
  return state
}

export const person = (username: string): Person => {
  const p = load().people[username]
  if (!p) throw new Error(`nobody called ${username} has been made yet`)
  return p
}

export const node = (name: string): NodeRecord => {
  const n = load().nodes[name]
  if (!n) throw new Error(`no node called ${name} has been commissioned yet`)
  return n
}
