import { defaultTheme } from "@checkout-studio/schema"
import type { CheckoutTheme } from "@checkout-studio/schema"
import { describe, expect, it } from "vitest"

import { toStripeAppearance } from "./appearance"

/**
 * The checkout theme, as Stripe understands it.
 *
 * The Payment Element renders in an iframe no stylesheet of ours reaches, so
 * what this function emits is the whole of a merchant's brand inside it.
 * These hold the three things that are easy to get wrong and invisible when
 * wrong: that references are followed, that dark is the theme's own dark, and
 * that a value we cannot vouch for is left out rather than guessed at.
 */

function themed(changes: Partial<CheckoutTheme>): CheckoutTheme {
  return { ...defaultTheme, ...changes }
}

function variables(theme: CheckoutTheme, scheme?: "light" | "dark") {
  return toStripeAppearance(theme, scheme).variables ?? {}
}

describe("the variables", () => {
  it("carries the brand colour Stripe paints its button with", () => {
    expect(
      variables(themed({ colors: { ...defaultTheme.colors, primary: "#ff0000" } }))["colorPrimary"],
    ).toBe("#ff0000")
  })

  it("takes the background from the surface a checkout sits on", () => {
    /*
     * Not `colors.background`. The element is mounted inside the page's
     * surface, and matching the page behind it would draw a rectangle a
     * shade off from everything around it.
     */
    expect(
      variables(themed({ colors: { ...defaultTheme.colors, surface: "#f0f0f0" } }))[
        "colorBackground"
      ],
    ).toBe("#f0f0f0")
  })

  it("halves the spacing base rather than passing it on", () => {
    const halved = variables(themed({ spacing: { ...defaultTheme.spacing, base: 8 } }))

    // Stripe multiplies its unit the way the theme multiplies its base, and
    // the two scales are not the same.
    expect(halved["spacingUnit"]).toBe("4px")
  })
})

describe("references", () => {
  it("follows one to the literal at the end", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, surface: "{colors.background}", background: "#fafafa" },
    })

    /*
     * The CSS compiler emits `var(--ck-color-background)` and lets the
     * cascade follow it. There is no cascade inside Stripe's iframe.
     */
    expect(variables(theme)["colorBackground"]).toBe("#fafafa")
  })

  it("follows a chain of them", () => {
    const theme = themed({
      colors: {
        ...defaultTheme.colors,
        surface: "{colors.background}",
        background: "{colors.surfaceRaised}",
        surfaceRaised: "#eeeeee",
      },
    })

    expect(variables(theme)["colorBackground"]).toBe("#eeeeee")
  })

  it("leaves out one that circles rather than sending a brace", () => {
    const theme = themed({
      colors: {
        ...defaultTheme.colors,
        surface: "{colors.background}",
        background: "{colors.surface}",
      },
    })

    /*
     * Stripe would ignore `{colors.background}` without saying so, and the
     * element would render in its default on a page nobody could explain.
     * Omitting it asks for Stripe's default on purpose.
     */
    expect(variables(theme)).not.toHaveProperty("colorBackground")
  })

  it("leaves out one that names nothing", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, surface: "{colors.nowhere}" },
    })

    expect(variables(theme)).not.toHaveProperty("colorBackground")
  })
})

describe("values it will not vouch for", () => {
  it("drops one that would not pass the renderer's own CSS check", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, primary: "red; } body { display: none" },
    })

    // The same gate the renderer puts in front of its stylesheet. Stripe
    // sanitises what it receives, which is their business rather than a
    // reason to send something we would refuse to write.
    expect(variables(theme)).not.toHaveProperty("colorPrimary")
  })

  it("keeps the rest of the theme when one value is dropped", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, primary: "red; } body { display: none" },
    })

    expect(variables(theme)["colorText"]).toBe(defaultTheme.colors.foreground)
  })
})

describe("the font", () => {
  it("sends the fallbacks, not the family alone", () => {
    /*
     * The iframe loads no font of ours. A merchant on a self-hosted family
     * gets whatever Stripe defaults to the moment the name does not match
     * something the customer already has.
     */
    const stack = variables(defaultTheme)["fontFamily"] ?? ""

    expect(stack).toContain(defaultTheme.typography.fontFamily.body.family)
    expect(stack.split(",").length).toBeGreaterThan(1)
  })

  it("quotes a family a CSS parser would not take bare", () => {
    const body = { ...defaultTheme.typography.fontFamily.body, family: "Helvetica Neue" }
    const theme = themed({
      typography: {
        ...defaultTheme.typography,
        fontFamily: { ...defaultTheme.typography.fontFamily, body },
      },
    })

    expect(variables(theme)["fontFamily"]).toContain('"Helvetica Neue"')
  })

  it("leaves a single-word family unquoted", () => {
    const body = { ...defaultTheme.typography.fontFamily.body, family: "Inter", fallback: [] }
    const theme = themed({
      typography: {
        ...defaultTheme.typography,
        fontFamily: { ...defaultTheme.typography.fontFamily, body },
      },
    })

    expect(variables(theme)["fontFamily"]).toBe("Inter")
  })
})

describe("dark", () => {
  const dark = themed({
    colors: { ...defaultTheme.colors, surface: "#ffffff" },
    dark: { colors: { surface: "#141414" } },
  })

  it("uses the theme's own dark value", () => {
    expect(variables(dark, "dark")["colorBackground"]).toBe("#141414")
  })

  it("leaves the light scheme alone", () => {
    expect(variables(dark, "light")["colorBackground"]).toBe("#ffffff")
  })

  it("is light when nobody says otherwise", () => {
    // A default that silently picked dark would flip every existing checkout.
    expect(variables(dark)["colorBackground"]).toBe("#ffffff")
  })

  it("asks Stripe for its night base", () => {
    /*
     * Our variables cover the surfaces and the text; the base covers the
     * icons, menus and error states we never name. Dark variables on a light
     * base is how an element ends up with light grey icons on a dark field.
     */
    expect(toStripeAppearance(dark, "dark").theme).toBe("night")
    expect(toStripeAppearance(dark, "light").theme).toBe("stripe")
  })

  it("keeps every colour dark does not mention", () => {
    // The overrides are a sparse mirror. Replacing the group wholesale would
    // lose twelve colours to gain one.
    expect(variables(dark, "dark")["colorText"]).toBe(defaultTheme.colors.foreground)
  })

  it("resolves a dark reference against the dark values", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, surface: "#ffffff", background: "#fafafa" },
      dark: { colors: { surface: "{colors.background}", background: "#0a0a0a" } },
    })

    expect(variables(theme, "dark")["colorBackground"]).toBe("#0a0a0a")
  })

  it("follows a dark reference into a value only the light theme has", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, surfaceRaised: "#e5e5e5" },
      dark: { colors: { surface: "{colors.surfaceRaised}" } },
    })

    // Dark overrides the surface and not what it points at, so the target is
    // the theme's own. A group replaced wholesale would resolve to nothing.
    expect(variables(theme, "dark")["colorBackground"]).toBe("#e5e5e5")
  })

  it("takes a dark font and a dark radius too", () => {
    const body = { ...defaultTheme.typography.fontFamily.body, family: "Georgia", fallback: [] }
    const theme = themed({
      dark: { radius: { md: "2px" }, typography: { fontFamily: { body } } },
    })
    const dark = variables(theme, "dark")

    expect(dark["borderRadius"]).toBe("2px")
    expect(dark["fontFamily"]).toBe("Georgia")
  })
})

describe("the rules", () => {
  it("draws the field border and the focus ring from the theme", () => {
    const rules = toStripeAppearance(defaultTheme).rules ?? {}

    expect(rules[".Input"]).toEqual({ borderColor: defaultTheme.colors.border })
    /*
     * The whole shadow, not just the colour in it. A ring whose width came
     * out as `0` or `30px` would still contain the right colour, and the
     * width is the part no theme token can check.
     */
    expect(rules[".Input:focus"]?.["boxShadow"]).toBe(`0 0 0 3px ${defaultTheme.colors.focusRing}`)
    expect(rules[".Label"]).toEqual({ color: defaultTheme.colors.foregroundMuted })
  })

  it("omits a rule whose colour will not resolve", () => {
    const theme = themed({
      colors: { ...defaultTheme.colors, border: "{colors.nowhere}" },
    })
    const rules = toStripeAppearance(theme).rules ?? {}

    // A rule with no colour in it is a rule that overrides Stripe's own with
    // nothing.
    expect(rules).not.toHaveProperty(".Input")
    expect(rules).toHaveProperty(".Label")
  })
})
