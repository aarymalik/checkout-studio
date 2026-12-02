import type { Appearance } from "@stripe/stripe-js"
import type { CheckoutTheme, FontDefinition } from "@checkout-studio/schema"
import { isSafeCssValue } from "@checkout-studio/schema"
import { resolveToken } from "@checkout-studio/renderer"

/**
 * The checkout theme, as Stripe understands it.
 *
 * docs/stripe-integration.md § Theme Mapping. The Payment Element renders in
 * a Stripe-owned iframe, so none of the page's CSS reaches it — not the
 * stylesheet the renderer compiles, not a custom property, nothing. The only
 * way a merchant's brand gets inside is this object, which is why a theme
 * change has to be translated rather than inherited.
 *
 * ## Values are resolved, not passed through
 *
 * A theme value may be a reference: `colors.surface` can hold the literal
 * string `{colors.background}`. The CSS compiler emits `var(--ck-color-...)`
 * and lets the cascade follow it; there is no cascade inside Stripe's iframe,
 * so every value here is followed to the literal at the end of the chain
 * first. A reference that cannot be followed is left out rather than sent as
 * a brace-wrapped string Stripe would quietly ignore.
 *
 * ## Dark is a scheme, not a second theme
 *
 * A theme carries its dark overrides inside it, so the caller says which one
 * the customer is seeing and the same theme produces either. The base is
 * Stripe's `night` for dark and `stripe` for light: our variables cover the
 * surfaces and the text, and the base covers everything underneath them that
 * we never name — icons, menus, the error states. Sending dark variables on a
 * light base is how an element ends up with light grey icons on a dark field.
 *
 * Nothing here guesses whether a colour is dark. The theme already says which
 * values are its dark ones, and a luminance test over an arbitrary CSS colour
 * string would be a second, worse answer to a question already settled.
 *
 * ## Omission is a working default
 *
 * Every variable is dropped rather than defaulted when its token will not
 * resolve or will not pass the CSS safety check. Stripe's own value is a
 * sensible one; a value we invented to fill a gap is a brand decision nobody
 * made.
 */

export type ColorScheme = "light" | "dark"

/** Which token each Appearance variable is cut from. */
const VARIABLES = {
  colorPrimary: "colors.primary",
  colorBackground: "colors.surface",
  colorText: "colors.foreground",
  colorDanger: "colors.danger",
  borderRadius: "radius.md",
} as const

/**
 * Half the spacing base.
 *
 * Stripe multiplies this unit the way the theme multiplies its own base, and
 * the two scales are not the same: an 8px base produces element padding that
 * swamps the fields beside it. Half lands the element on the page's rhythm
 * without inheriting its generosity.
 */
const SPACING_DIVISOR = 2

/**
 * How wide a ring Stripe draws around a focused field.
 *
 * Not a theme token, because the checkout theme has none to take: focus
 * styling on our own elements is whatever a user sets on the node, and there
 * is no node of ours inside the iframe. The width is a property of Stripe's
 * field; the colour beside it is the merchant's.
 */
// design-system-ignore: a ring drawn inside somebody else's iframe, where no token of ours reaches.
const FOCUS_RING_WIDTH = "3px"

function isDark(scheme: ColorScheme): boolean {
  return scheme === "dark"
}

/**
 * One group with its overrides laid over it.
 *
 * A key the overrides carry as `undefined` is not an override — the sparse
 * shape means "dark does not mention this", and spreading it straight would
 * punch a hole in the theme where a value is required.
 *
 * The values are `unknown` rather than `Partial<T>` because the dark mirror is
 * not quite `T`'s partial: where the theme holds a value per breakpoint, dark
 * holds some of them, so `Partial<T>` rejects the very shape this exists to
 * take. The keys are still `T`'s, which is the part worth checking — a group
 * named wrongly is a silent no-op, and a value of the wrong type is a theme
 * the schema would already have refused.
 */
function overlay<T extends object>(
  base: T,
  over: { readonly [K in keyof T]?: unknown } | undefined,
): T {
  if (over === undefined) return base

  const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) }

  for (const [key, value] of Object.entries(over)) {
    if (value !== undefined) merged[key] = value
  }

  return merged as T
}

/**
 * The theme as this scheme sees it.
 *
 * Dark is stored as a sparse mirror holding only what it changes, so the two
 * are merged a group at a time. A whole-object spread would not do: it would
 * replace `colors` with the handful dark overrides and lose every colour dark
 * leaves alone, and a reference pointing at one of those would then resolve to
 * nothing.
 *
 * Only the groups this file reads are merged. A dark override of the type
 * scale is real and is not part of what Stripe is being told, so folding it in
 * here would mean merging per field to avoid dropping the rest of a partially
 * overridden step — machinery for a value nothing below asks for.
 */
function viewFor(theme: CheckoutTheme, scheme: ColorScheme): CheckoutTheme {
  const dark = theme.dark

  if (!isDark(scheme) || dark === undefined) return theme

  return {
    ...theme,
    colors: overlay(theme.colors, dark.colors),
    radius: overlay(theme.radius, dark.radius),
    spacing: overlay(theme.spacing, dark.spacing),
    typography: {
      ...theme.typography,
      fontFamily: overlay(theme.typography.fontFamily, dark.typography?.fontFamily),
    },
  }
}

/** A theme value safe to put in a stylesheet, or undefined. */
function css(view: CheckoutTheme, path: string): string | undefined {
  const value = resolveToken(view, path)

  if (typeof value !== "string") return undefined

  /*
   * The same gate the renderer puts in front of its own stylesheet. Stripe
   * sanitises what it receives, and that is their business rather than a
   * reason for us to send something we would refuse to write ourselves.
   */
  return isSafeCssValue(value) ? value : undefined
}

/**
 * The family and its fallbacks, as one CSS stack.
 *
 * The family alone is what the spec's sketch sends, and it is not enough: the
 * iframe loads no font of ours, so a merchant on a self-hosted or Google
 * family gets whatever Stripe defaults to the moment the name does not match
 * something the customer already has. The fallbacks are the stack that was
 * chosen for exactly this.
 */
function fontStack(font: FontDefinition): string {
  return [font.family, ...font.fallback]
    .map((family) => (/^[A-Za-z][A-Za-z0-9-]*$/u.test(family) ? family : `"${family}"`))
    .join(", ")
}

export function toStripeAppearance(
  theme: CheckoutTheme,
  scheme: ColorScheme = "light",
): Appearance {
  const view = viewFor(theme, scheme)
  const variables: Record<string, string> = {}

  for (const [variable, path] of Object.entries(VARIABLES)) {
    const value = css(view, path)

    if (value !== undefined) variables[variable] = value
  }

  variables["fontFamily"] = fontStack(view.typography.fontFamily.body)

  const base = resolveToken(view, "spacing.base")

  if (typeof base === "number") variables["spacingUnit"] = `${base / SPACING_DIVISOR}px`

  const border = css(view, "colors.border")
  const focusRing = css(view, "colors.focusRing")
  const muted = css(view, "colors.foregroundMuted")

  return {
    theme: isDark(scheme) ? "night" : "stripe",
    variables,
    rules: {
      ...(border === undefined ? {} : { ".Input": { borderColor: border } }),
      ...(focusRing === undefined
        ? {}
        : { ".Input:focus": { boxShadow: `0 0 0 ${FOCUS_RING_WIDTH} ${focusRing}` } }),
      ...(muted === undefined ? {} : { ".Label": { color: muted } }),
    },
  }
}
