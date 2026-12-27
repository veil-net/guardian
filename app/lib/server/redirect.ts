import { redirect } from "next/navigation"

export type RedirectSearchParams = Promise<Record<string, string | string[] | undefined>>

/** Preserves incoming query parameters across legacy `/protect/*` redirects. */
export async function redirectWithQuery(target: string, searchParams: RedirectSearchParams): Promise<never> {
  const sp = await searchParams
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(sp)) {
    if (Array.isArray(value)) {
      for (const v of value) qs.append(key, v)
    } else if (value !== undefined) {
      qs.set(key, value)
    }
  }
  const query = qs.toString()
  redirect(query ? `${target}?${query}` : target)
}
