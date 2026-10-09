import { test } from "@playwright/test"

import { call } from "./support/bff"
import { signedIn } from "./support/people"
import { load } from "./support/state"

/**
 * Best effort, whatever happened before: every node still active is revoked
 * and the sub-realms archived, as an operator winding a deployment down would.
 * ci/system/inside.sh then removes the machines and the stack themselves.
 */
test("revoke what is still active, and archive the sub-realms", async ({ browser }) => {
  const { people, realms } = load()
  if (!people.sysadmin?.totp) return
  const { context, page } = await signedIn(browser, "sysadmin")
  try {
    for (const id of Object.values(realms)) {
      const nodes = await call(page, "GET", `/realms/${id}/nodes?status=active`)
      for (const n of (nodes.body ?? []) as { id: string }[]) await call(page, "DELETE", `/realms/${id}/nodes/${n.id}`)
      if (id !== realms.root) await call(page, "DELETE", `/realms/${id}`)
    }
  } finally {
    await context.close()
  }
})
