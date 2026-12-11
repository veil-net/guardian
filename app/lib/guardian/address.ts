/**
 * The overlay address the API gives a node commissioned with none asked for:
 * the lowest host address in the realm's range that no active node holds,
 * above the network address and below the broadcast one
 * (`allocateAddress` in api/src/conflux-node/conflux-node.service.ts). A
 * revoked node's address is free again. Null when the range is full or not an
 * IPv4 range, which the API alone then answers for.
 */
export function lowestFree(cidr: string, held: Iterable<string>): string | null {
  const [base, bits] = cidr.split("/")
  const start = v4(base)
  const prefix = Number(bits)
  if (start === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null

  const size = 2 ** (32 - prefix)
  const network = Math.floor(start / size) * size
  const taken = new Set<number>()
  for (const address of held) {
    const n = v4(address)
    if (n !== null) taken.add(n)
  }
  for (let a = network + 1; a < network + size - 1; a++) {
    if (!taken.has(a)) return dotted(a)
  }
  return null
}

/** An IPv4 address as a number, or null for anything else. */
function v4(address: string): number | null {
  const parts = address.split(".")
  if (parts.length !== 4) return null
  let n = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null
    n = n * 256 + Number(part)
  }
  return n
}

const dotted = (n: number) => [2 ** 24, 2 ** 16, 2 ** 8, 1].map((d) => Math.floor(n / d) % 256).join(".")
