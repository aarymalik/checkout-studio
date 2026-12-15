import { describe, expect, it } from "vitest"

import { host, registry } from "./registry"

/**
 * That the plugins are actually installed in this build.
 *
 * The thing worth testing is not that `PluginHost` works — plugin-sdk has
 * tests for that — but that this application wires it up. Ten features in this
 * project were built, tested and reached by nothing, and a plugin registered in
 * a test harness while the product ships an empty registry is exactly that
 * shape: every page would render as unsupported placeholders and every test
 * would pass.
 */
describe("the studio's registry", () => {
  it("activated every core plugin", () => {
    expect(host.records().map((record) => [record.manifest.id, record.state])).toEqual([
      ["core-layout", "active"],
      ["core-content", "active"],
      ["core-embed", "active"],
      ["core-forms", "active"],
      ["checkout", "active"],
      ["marketing", "active"],
    ])
  })

  it("let them share the core namespace without replacing each other", () => {
    /*
     * Three plugins, one namespace, which docs/component-library.md requires
     * and the host allows only because each declares it. A duplicate type id
     * would still be refused, so each added to `core.*` and replaced nothing
     * in it — the test for that rule is in plugin-sdk.
     */
    expect(registry.has("core.section")).toBe(true)
    expect(registry.has("core.heading")).toBe(true)
    expect(registry.has("core.html-block")).toBe(true)
    expect(registry.has("core.input")).toBe(true)
    expect(registry.has("core.radio-group")).toBe(true)
  })

  it("carries a plugin's document rules into the registry too", () => {
    /*
     * Page-level rules, which arrive as document validators rather than on a
     * component because no single node can answer them: whether a heading
     * level is wrong depends on what came before it, and whether an embed is
     * too close to the payment form depends on what else is in its section.
     */
    expect(registry.documentValidators().map((entry) => entry.rule)).toEqual([
      "core-content.heading-order",
      "core-embed.embed-beside-payment",
      "core-forms.condition-cycle",
      /*
       * Seven page-level rules for a checkout. Three are about the cart —
       * whether anything on the page is for sale, and whether a coupon field
       * is the only one — and four are about taking money: a payment with
       * nothing to sell, something for sale with no way to pay, two ways to
       * pay, and prices in no currency.
       */
      "checkout.cart-without-product",
      "checkout.total-without-product",
      "checkout.duplicate-coupon",
      "checkout.payment-without-product",
      "checkout.product-without-payment",
      "checkout.duplicate-payment",
      "checkout.missing-currency",
    ])
  })

  it("resolves the root type every document already has", () => {
    // `core.page` is `ROOT_TYPE` in packages/schema. Until this plugin existed,
    // every document's root fell through to the unsupported fallback.
    expect(registry.get("core.page")?.name).toBe("Page")
  })

  it("resolves Section", () => {
    expect(registry.get("core.section")?.container).toBe(true)
  })

  it("keeps the page out of what a user can insert", () => {
    expect(registry.get("core.page")?.insertable).toBe(false)
    expect(registry.get("core.section")?.insertable).toBeUndefined()
  })
})
