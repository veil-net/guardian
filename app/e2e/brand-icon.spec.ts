import { createHash } from "node:crypto"

import { expect, test } from "./fixtures"

// SHA-256 of the stock create-next-app favicon.ico shipped before Guardian's own mark.
const NEXT_DEFAULT_FAVICON_SHA256 = "2b8ad2d33455a8f736fc3a8ebf8f0bdea8848ad4c0db48a2833bd0f9cd775932"

test.describe("brand icon @desktop", () => {
  for (const route of ["/login", "/overview"]) {
    test(`serves Guardian's own VeilNet globe icons on ${route} instead of the Next.js default`, async ({
      page,
    }) => {
      await page.goto(route)

      const icoLink = page.locator('head link[rel="icon"][type="image/x-icon"]').first()
      const icoHref = await icoLink.getAttribute("href")
      expect(icoHref, `expected an ICO favicon link in <head> on ${route}`).toBeTruthy()
      const icoRes = await page.request.get(icoHref!)
      expect(icoRes.status()).toBe(200)
      expect(icoRes.headers()["content-type"]).toMatch(/image\/(x-icon|vnd\.microsoft\.icon)/)
      const icoBuf = await icoRes.body()
      // ICO header: reserved 0x0000, type 0x0001, 3 embedded sizes (16, 32, 48)
      expect(icoBuf.subarray(0, 4).toString("hex")).toBe("00000100")
      expect(icoBuf.readUInt16LE(4)).toBe(3)
      const sha = createHash("sha256").update(icoBuf).digest("hex")
      expect(sha).not.toBe(NEXT_DEFAULT_FAVICON_SHA256)

      // Also verify /favicon.ico directly for browsers that request the root path.
      const rootIcoRes = await page.request.get("/favicon.ico")
      expect(rootIcoRes.status()).toBe(200)
      expect(createHash("sha256").update(await rootIcoRes.body()).digest("hex")).toBe(sha)

      const svgLink = page.locator('head link[rel="icon"][type="image/svg+xml"]').first()
      const svgHref = await svgLink.getAttribute("href")
      expect(svgHref, `expected an SVG favicon link in <head> on ${route}`).toBeTruthy()
      expect(await svgLink.getAttribute("sizes")).toBe("any")
      const svgRes = await page.request.get(svgHref!)
      expect(svgRes.status()).toBe(200)
      expect(svgRes.headers()["content-type"]).toContain("image/svg+xml")
      const svgBody = await svgRes.text()
      expect(svgBody).toContain("<svg")
      expect(svgBody).toContain("<circle")

      const appleLink = page.locator('head link[rel="apple-touch-icon"]').first()
      const appleHref = await appleLink.getAttribute("href")
      expect(appleHref, `expected an apple-touch-icon link in <head> on ${route}`).toBeTruthy()
      expect(await appleLink.getAttribute("sizes")).toBe("180x180")
      const appleRes = await page.request.get(appleHref!)
      expect(appleRes.status()).toBe(200)
      expect(appleRes.headers()["content-type"]).toContain("image/png")
      const appleBuf = await appleRes.body()
      // PNG signature + IHDR dimensions 180x180
      expect(appleBuf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
      expect(appleBuf.readUInt32BE(16)).toBe(180)
      expect(appleBuf.readUInt32BE(20)).toBe(180)
    })
  }
})
