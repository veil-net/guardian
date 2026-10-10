import { createHmac } from "node:crypto"

import type { Person } from "./state"

/**
 * RFC 6238 as the realm sets it (keycloak/realms/standalone.json): HMAC-SHA256,
 * six digits, thirty-second steps.
 */
const STEP_MS = 30_000

function base32(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  let bits = ""
  for (const c of text.replace(/[\s=]/g, "").toUpperCase()) {
    const i = alphabet.indexOf(c)
    if (i < 0) throw new Error("not a base32 TOTP secret")
    bits += i.toString(2).padStart(5, "0")
  }
  const bytes: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac("sha256", base32(secret)).update(counter).digest()
  const offset = mac[mac.length - 1] & 0x0f
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}

/**
 * A code for a step this person has not used yet — waiting for the next step
 * when the current one was spent — and the step, to record against them.
 */
export async function freshCode(person: Pick<Person, "totp" | "step">): Promise<{ code: string; step: number }> {
  if (!person.totp) throw new Error("no TOTP secret enrolled")
  let step = Math.floor(Date.now() / STEP_MS)
  if (person.step !== undefined && step <= person.step) {
    await new Promise((resolve) => setTimeout(resolve, (person.step! + 1) * STEP_MS - Date.now() + 250))
    step = Math.floor(Date.now() / STEP_MS)
  }
  return { code: codeAt(person.totp, step), step }
}
