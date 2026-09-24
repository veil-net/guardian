import { readFileSync } from "node:fs"
import { join } from "node:path"

/** The deployment root, where setup.sh populated `secrets/`. */
export const ROOT = join(__dirname, "..", "..")

/** Reads one value out of the deployment's settings, `secrets/.env`. */
export function envFile(key: string, fallback: string) {
  try {
    const line = readFileSync(join(ROOT, "secrets", ".env"), "utf8")
      .split("\n")
      .findLast((l) => l.startsWith(`${key}=`))
    return line?.slice(key.length + 1).trim() || fallback
  } catch {
    return fallback
  }
}

/** Where nodes reach the API; every manifest's renewalUrl starts with it. */
export const API_URL = envFile("GUARDIAN_API_URL", "http://localhost:3001")
