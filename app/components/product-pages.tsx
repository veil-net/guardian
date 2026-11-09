"use client"

import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"

import { Card } from "@/components/ui/card"
import { StatusDot } from "@/components/console/primitives"
import { pagesBeyondOverview, useNavPages, type ProductId } from "@/components/nav-pages"

/**
 * A phone's way to a product's own pages, at the top of its overview: the
 * sidebar's list, where there is no sidebar. The tab bar leads here, so any
 * page of a product is two taps away. A wide screen has the sidebar instead.
 */
export function ProductPages({ product: id }: { product: ProductId }) {
  const { products } = useNavPages()
  const product = products.find((p) => p.id === id)
  const pages = product ? pagesBeyondOverview(product) : []
  if (!product || !pages.length) return null
  return (
    <nav aria-label={`${product.title} pages`} className="md:hidden">
      <Card className="gap-0 py-0">
        <ul>
          {pages.map((p) => (
            <li key={p.href} className="border-b last:border-0">
              <Link
                href={p.href}
                className="flex items-center gap-3 px-4 py-3 text-sm font-medium outline-none active:bg-muted focus-visible:bg-muted"
              >
                {p.title}
                {p.badge && (
                  <span className="flex items-center gap-1.5 text-xs font-medium text-foreground/60 tabular-nums">
                    <StatusDot tone={p.badge.tone} />
                    {p.badge.text}
                    <span className="sr-only"> {p.badge.label}</span>
                  </span>
                )}
                <ChevronRightIcon aria-hidden className="ml-auto size-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </nav>
  )
}
