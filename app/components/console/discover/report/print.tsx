"use client"

import * as React from "react"

/**
 * How the readiness report prints: what every page carries, and the theme it
 * prints in. The shell keeps itself off the page already (the console layout's
 * `print:` classes); this is the document's own.
 */

/**
 * A value as a CSS string, escaped: a quote, a backslash, a line break or a
 * `<` (which would end the style element) can never leave it. What goes into
 * the page's print styles goes through here, however it was checked before.
 */
export const cssString = (value: string) =>
  `"${value.replace(/["\\\n\r\f<]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`

/**
 * The page's margins, and where Chromium prints them (`@page` margin boxes):
 * the report's short id at the foot's start, and "Page X of Y" at its end.
 * No page size: the print dialog chooses. Marks keep their colour in print,
 * as the screen draws them.
 */
export function PrintStyles({ shortId }: { shortId: string }) {
  return (
    <style>{`@page {
  margin: 14mm 14mm 16mm;
  @bottom-left { content: ${cssString(shortId)}; font: 8pt ui-monospace, monospace; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt ui-sans-serif, system-ui, sans-serif; }
}
@media print {
  [data-report] { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}`}</style>
  )
}

/**
 * The marking at the top and the foot of every printed page, in every
 * browser: fixed elements repeat on each page, and the document sits in a
 * table whose header and footer, which repeat too, keep the room they take.
 * On screen there is no frame, and the document's own bands carry the marking.
 */
export function PrintFrame({ marking, children }: { marking: string; children: React.ReactNode }) {
  const band = "hidden text-center text-xs font-semibold tracking-widest print:fixed print:inset-x-0 print:block"
  return (
    <>
      <div aria-hidden data-marking className={`${band} print:top-0`}>
        {marking}
      </div>
      <div aria-hidden data-marking className={`${band} print:bottom-0`}>
        {marking}
      </div>
      <table role="presentation" className="block w-full print:table! print:table-fixed">
        <thead aria-hidden className="hidden print:table-header-group!">
          <tr>
            <td>
              <div className="h-8" />
            </td>
          </tr>
        </thead>
        <tbody className="block print:table-row-group!">
          <tr className="block print:table-row!">
            <td className="block p-0 print:table-cell!">{children}</td>
          </tr>
        </tbody>
        <tfoot aria-hidden className="hidden print:table-footer-group!">
          <tr>
            <td>
              <div className="h-8" />
            </td>
          </tr>
        </tfoot>
      </table>
    </>
  )
}

/**
 * A dark console prints light: `.dark` comes off as printing starts --
 * `beforeprint`, or the print media query matching, whichever comes first --
 * and goes back once it ends. Only a class this took off is put back.
 */
export function usePrintLight() {
  React.useEffect(() => {
    const root = document.documentElement
    let taken = false
    const before = () => {
      if (taken || !root.classList.contains("dark")) return
      root.classList.remove("dark")
      taken = true
    }
    const after = () => {
      if (!taken) return
      root.classList.add("dark")
      taken = false
    }
    const media = window.matchMedia("print")
    const change = (e: MediaQueryListEvent) => (e.matches ? before() : after())
    window.addEventListener("beforeprint", before)
    window.addEventListener("afterprint", after)
    media.addEventListener("change", change)
    return () => {
      window.removeEventListener("beforeprint", before)
      window.removeEventListener("afterprint", after)
      media.removeEventListener("change", change)
      after()
    }
  }, [])
}
