"use client"

import { Page, PageHeader } from "@/components/console/primitives"
import { useNavPages, type ProductId } from "@/components/nav-pages"
import { ProductPages } from "@/components/product-pages"

/**
 * A page whose view arrives with its product's redesign: its name and one line
 * saying so. Only its route shows it; nothing links here until the view does.
 */
export function LaterView({ href }: { href: string }) {
  const { name } = useNavPages()
  const { product, page } = name(href)
  return (
    <Page>
      <PageHeader title={page?.title ?? ""} description={`This page arrives with ${product?.title ?? "its product"}'s redesign.`} />
    </Page>
  )
}

/**
 * A product's overview until its redesign brings one: its name, one line
 * saying so, and on a phone the product's own pages. Audit's, until its own.
 */
export function ProductHomeView({ product: id }: { product: Exclude<ProductId, "overview" | "discover" | "protect" | "manage" | "deployment"> }) {
  const { name } = useNavPages()
  const product = name(`/${id}`).product
  const title = product?.title ?? ""
  return (
    <Page>
      <PageHeader title={title} description={`${title}'s overview arrives with its redesign.`} />
      <ProductPages product={id} />
    </Page>
  )
}
