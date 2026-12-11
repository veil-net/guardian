import { createHash } from "node:crypto"

import { expect, test } from "./fixtures"

// SHA-256 of the stock create-next-app favicon.ico shipped before Guardian's own mark.
const NEXT_DEFAULT_FAVICON_SHA256 = "2b8ad2d33455a8f736fc3a8ebf8f0bdea8848ad4c0db48a2833bd0f9cd775932"

test.describe("brand icon", () => {
  test("serves Guardian's own VeilNet globe icons instead of the Next.js default", async ({ page }) => {
    await page.goto("/login")

    const svgHref = await page.locator('head link[rel="icon"][type="image/svg+xml"]').first().getAttribute("href")
    expect(svgHref, "expected an SVG favicon link in <head>").toBeTruthy()
    const svgRes = await page.request.get(svgHref!)
    expect(svgRes.status()).toBe(200)
    expect(svgRes.headers()["content-type"]).toContain("image/svg+xml")
    const svgBody = await svgRes.text()
    expect(svgBody).toContain("<svg")
    expect(svgBody).toContain("<circle")

    const appleHref = await page.locator('head link[rel="apple-touch-icon"]').first().getAttribute("href")
    expect(appleHref, "expected an apple-touch-icon link in <head>").toBeTruthy()
    const appleRes = await page.request.get(appleHref!)
    expect(appleRes.status()).toBe(200)
    expect(appleRes.headers()["content-type"]).toContain("image/png")
    const appleBuf = await appleRes.body()
    expect(appleBuf.subarray(0, 4).toString("hex")).toBe("89504e47")

    const icoRes = await page.request.get("/favicon.ico")
    expect(icoRes.status()).toBe(200)
    const icoBuf = await icoRes.body()
    // ICO header: reserved 0x0000, type 0x0001
    expect(icoBuf.subarray(0, 4).toString("hex")).toBe("00000100")
    const sha = createHash("sha256").update(icoBuf).digest("hex")
    expect(sha).not.toBe(NEXT_DEFAULT_FAVICON_SHA256)
  })
})
