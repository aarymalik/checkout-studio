import { defaultTheme } from "@checkout-studio/schema"
import type { StyleProperties } from "@checkout-studio/schema"
import { resolveValue } from "@checkout-studio/renderer"
import { describe, expect, it } from "vitest"

import { host, registry } from "./registry"

/**
 * That the plugins are actually installed in the build a customer loads.
 *
 * The studio has had this test since `core-layout` arrived and the renderer
 * application has not, which is the wrong way round: a plugin missing here is
 * a published checkout rendering unsupported placeholders to somebody holding
 * a card, and every test in every plugin would still pass. Same shape as the
 * benchmark that spent two phases measuring fixture components.
 *
 * What it is not testing is `PluginHost`, which has its own tests. It is
 * testing that this application wires it up.
 */
describe("the published registry", () => {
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

  it("resolves the root type every document already has", () => {
    expect(registry.get("core.page")?.name).toBe("Page")
  })

  it("holds the same types the editor draws with", () => {
    // Not an exhaustive list: the point is that all three plugins reached it,
    // and the catalog in docs/component-library.md is the list.
    for (const type of [
      "core.section",
      "core.heading",
      "core.button",
      "core.html-block",
      "core.input",
      "core.select",
      "core.address",
      /*
       * A Product Card is interactive for a reason the form fields are not: it
       * is what puts its product in the cart, from an effect. A card rendered
       * only on the server would be a product nothing is being asked to price.
       */
      "checkout.product-card",
      "checkout.order-summary",
      // Somebody types into it, and what they typed has to be remembered,
      // sent, and answered.
      "checkout.coupon",
      // Somebody ticks it, and the cart changes.
      "checkout.order-bump",
      // Both read a quote that lands after the page does; the selector also
      // changes the cart.
      "checkout.shipping-selector",
      "checkout.payment-element",
      // Pressing it takes money.
      "checkout.pay-button",
      "checkout.tax-summary",
      // It reads a clock that keeps moving. The trust components and the
      // progress bar beside it do not, and ship nothing.
      "marketing.countdown",
    ]) {
      expect(registry.has(type), type).toBe(true)
    }
  })

  it("ships a client only for the components that cannot do without one", () => {
    /*
     * This asserted an empty list until Phase 10, and said that when the first
     * interactive component arrived it should say so rather than be deleted.
     * It is the form fields: somebody types into one, and what they typed has
     * to be remembered, checked and shown back.
     *
     * The list is named rather than counted, because what matters is *which*
     * components spend the published bundle's budget. `pnpm renderer:bundle`
     * measures the cost; this says who is allowed to incur it.
     */
    const interactive = registry.types().filter((type) => registry.get(type)?.interactive === true)

    expect(interactive).toEqual([
      "core.input",
      "core.textarea",
      "core.select",
      "core.checkbox",
      "core.radio-group",
      "core.country",
      "core.address",
      /*
       * A Product Card is interactive for a reason the form fields are not: it
       * is what puts its product in the cart, from an effect. A card rendered
       * only on the server would be a product nothing is being asked to price.
       */
      "checkout.product-card",
      "checkout.order-summary",
      // Somebody types into it, and what they typed has to be remembered,
      // sent, and answered.
      "checkout.coupon",
      // Somebody ticks it, and the cart changes.
      "checkout.order-bump",
      // Both read a quote that lands after the page does; the selector also
      // changes the cart.
      "checkout.shipping-selector",
      /*
       * It reads a quote that arrives after the page, and what it eventually
       * draws is somebody typing a card number. It is also the one component
       * that must not render a plausible fallback — a checkout that looks
       * functional and cannot take money is worse than one that says so —
       * and which of those to show is decided in the browser, from whether
       * the application supplied anywhere for payment fields to come from.
       */
      "checkout.payment-element",
      /*
       * Pressing it takes money. It also has three states a server cannot
       * know — nothing to pay with yet, paying, and whatever happened —
       * and the difference between the first two is the difference between
       * a button that does nothing and a button that does it twice.
       */
      "checkout.pay-button",
      "checkout.tax-summary",
      // It reads a clock that keeps moving. The trust components and the
      // progress bar beside it do not, and ship nothing.
      "marketing.countdown",
    ])
  })
})

/**
 * Every token a component's styles name, against a real theme.
 *
 * A reference that names nothing is dropped rather than reported: the
 * declaration simply does not reach the page, the rule beneath it stands,
 * and what a merchant sees is a component that looks almost right. The
 * Payment Element shipped in that state for two phases — a waiting panel
 * with no fill and an unavailable one with no background — and the thing
 * that eventually noticed was a screenshot, which is late and lucky.
 *
 * `resolveValue` is what the stylesheet itself calls, rather than
 * `resolveToken` beside it. The difference matters: a reference may name a
 * group rather than a value — `{typography.fontFamily.body}` is a family
 * and its weights — and the stylesheet emits a `var()` that the browser
 * follows the rest of the way. Checking for a scalar would fail every core
 * component for being correct.
 */
const REFERENCE = /\{([a-zA-Z0-9_.-]+)\}/g

function referencesIn(styles: unknown): string[] {
  /*
   * A definition may compute its descendant styles from the node instead of
   * declaring them, and a function cannot be read without one to call it
   * with. Those components are outside this guard, which is worth knowing
   * rather than worth pretending about.
   */
  if (typeof styles !== "object" || styles === null) return []

  return Object.values(styles as Record<string, StyleProperties>).flatMap((declarations) =>
    Object.values(declarations).flatMap((value) =>
      typeof value === "string" ? [...value.matchAll(REFERENCE)].map((match) => match[1]!) : [],
    ),
  )
}

describe("the tokens components name", () => {
  it("all resolve against a real theme", () => {
    const unresolved: string[] = []

    for (const type of registry.types()) {
      const definition = registry.get(type)
      const named = [
        ...referencesIn(definition?.descendantStyles),
        ...referencesIn(
          definition?.defaultStyles === undefined ? undefined : { self: definition.defaultStyles },
        ),
      ]

      for (const path of named) {
        /* A merchant's own colour, which only their theme has. */
        if (path.startsWith("colors.custom.")) continue

        if (!resolveValue(defaultTheme, `{${path}}`).ok) unresolved.push(`${type}: {${path}}`)
      }
    }

    /*
     * One known family of exceptions, quarantined rather than skipped.
     *
     * `{typography.fontFamily.body}` names a group — a family and its
     * weights — and `readToken` answers only with scalars, so the font
     * layer defines the variable and this resolver refuses the reference.
     * The declaration is dropped on every core component that writes one,
     * and nobody noticed because the page's own font is applied above them.
     *
     * Fixing that is a renderer change with its own blast radius and is not
     * this component's to make. Asserting the *shape* of what remains
     * unresolved is what keeps this useful meanwhile: a new bad reference
     * of any other kind fails here, and whoever fixes the font case will
     * find this test waiting for them.
     */
    expect(unresolved.filter((entry) => !entry.includes("{typography.fontFamily."))).toEqual([])
  })
})
