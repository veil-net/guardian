import { SLUG_ID } from "@/lib/guardian/types"

/**
 * The name the API gives a person's agent account when none is asked for
 * (`defaultName` in api/src/agent/agent-account.service.ts): `agent-` and the
 * username, lower case, each run of anything outside `a-z 0-9 . _ -` one
 * dash, at most 63 characters, and `agent` where that is not a valid name.
 * Where another account already has that name, the API adds a dash and four
 * hex digits to it (cut to 58 characters first), so the account made may be
 * named so. Plain TypeScript, so the fixtures can name the account the same way.
 */

export function agentAccountName(username: string | null | undefined): string {
  const base = (username ?? "agent")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
  const name = `agent-${base}`.slice(0, 63).replace(/[._-]+$/, "")
  return SLUG_ID.test(name) ? name : "agent"
}
