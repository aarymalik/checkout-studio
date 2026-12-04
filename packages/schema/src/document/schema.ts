import { z } from "zod"

/**
 * The checkout document.
 *
 * Declared once as Zod and inferred into TypeScript, so the shape that is
 * validated at runtime and the shape the editor is typed against cannot drift.
 * Writing the interfaces by hand and the validators separately is how a field
 * ends up optional in one and required in the other.
 *
 * Nothing here knows what a component is. Types are opaque strings and props
 * are opaque records: the engine validates structure and references, and every
 * component-specific rule arrives through a registry. That is what keeps
 * checkout logic out of the thing that would otherwise have to know about it.
 *
 * See docs/schema.md.
 */

/** `<namespace>.<kebab-name>`, per docs/component-library.md. */
export const typeId = z
  .string()
  .regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/, "Expected <namespace>.<kebab-name>")

export const nodeId = z.string().min(1).max(64)

/**
 * A page that used a since-removed plugin still opens.
 *
 * Its nodes load as this type carrying their original data, so nothing is lost
 * and the page fully recovers when the plugin returns. See
 * docs/state-management.md § Validation.
 */
export const UNSUPPORTED_TYPE = "core.unsupported"

/** The three breakpoints, widest first. They cascade in this order. */
export const BREAKPOINTS = ["desktop", "tablet", "mobile"] as const
export const breakpoint = z.enum(BREAKPOINTS)
export type Breakpoint = (typeof BREAKPOINTS)[number]

/** Within a breakpoint, every state inherits from `base`. */
export const STATES = ["base", "hover", "focus", "active", "disabled"] as const
export const styleState = z.enum(STATES)
export type StyleState = (typeof STATES)[number]

/**
 * A style declaration.
 *
 * Deliberately unvalidated beyond being JSON: the set of properties is the
 * design system's business and grows with it, and a schema that enumerated them
 * would reject a document produced by a newer version of the product.
 */
export const styleValue = z.union([z.string(), z.number(), z.boolean(), z.null()])
export const styleProperties = z.record(z.string(), styleValue)

export const stateStyles = z.partialRecord(styleState, styleProperties)
export const responsiveStyles = z.partialRecord(breakpoint, stateStyles)

/**
 * An asset is referenced, never embedded.
 *
 * The renderer resolves the reference to an optimised URL at render time, so
 * assets can be moved, re-optimised or re-hosted without touching a page.
 */
export const assetReference = z.object({ $asset: z.string().min(1) }).strict()

/** A prop bound to a value supplied at render time. */
export const variableReference = z.object({ $var: z.string().min(1) }).strict()

/**
 * A property value.
 *
 * Recursive, because props hold nested structures — a list of features, a set
 * of columns — and flattening them would push structure into the property name.
 */
/**
 * `$` starts a reference, and nothing else.
 *
 * Without this, `{ "$asset": "ast_9f2a", "src": "..." }` — a reference somebody
 * typed a second key into — matches the plain-object branch and is accepted as
 * data. It would then render as nothing at all, with no error anywhere, because
 * the renderer looks for a reference and finds an object that is not quite one.
 */
const plainObject = z.record(
  z.string().refine((key) => !key.startsWith("$"), {
    message: "Keys beginning with $ are reserved for references.",
  }),
  propValueLazy(),
)

function propValueLazy(): z.ZodType<PropValue> {
  return z.lazy(() => propValue)
}

export const propValue: z.ZodType<PropValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    assetReference,
    variableReference,
    z.array(propValueLazy()),
    plainObject,
  ]),
)

export type PropValue =
  | string
  | number
  | boolean
  | null
  | { $asset: string }
  | { $var: string }
  | PropValue[]
  | { [key: string]: PropValue }

export const props = z.record(z.string(), propValue)

/**
 * When a node renders.
 *
 * `hidden` is the editor's own switch and is absolute — a hidden node renders
 * nowhere. Conditions are evaluated at render time against data the plugins
 * supply; the engine defines the shape and never the sources.
 */
export const visibilityCondition = z
  .object({
    /** e.g. "order.total", "customer.country". */
    source: z.string().min(1),
    operator: z.enum(["equals", "not-equals", "greater-than", "less-than", "exists", "empty"]),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  })
  .strict()

export const visibility = z
  .object({
    hidden: z.boolean().default(false),
    breakpoints: z.array(breakpoint).optional(),
    conditions: z.array(visibilityCondition).optional(),
  })
  .strict()

export const animation = z
  .object({
    type: z.string().min(1),
    trigger: z.enum(["load", "scroll", "hover", "click"]).default("load"),
    durationMs: z.number().int().nonnegative().max(60_000).optional(),
    delayMs: z.number().int().nonnegative().max(60_000).optional(),
    easing: z.string().optional(),
  })
  .strict()

/**
 * Editor-only information. Never affects rendering.
 */
export const nodeMetadata = z
  .object({
    locked: z.boolean().default(false),
    name: z.string().max(200).optional(),
    notes: z.string().max(2_000).optional(),
    tags: z.array(z.string().max(50)).max(50).optional(),
  })
  .strict()

export const node = z
  .object({
    id: nodeId,
    type: typeId,
    /** Null on the root, and only on the root. */
    parentId: nodeId.nullable(),
    /** Ordered. The renderer follows this order. */
    children: z.array(nodeId),
    props: props.default({}),
    styles: responsiveStyles.default({}),
    visibility: visibility.default({ hidden: false }),
    animations: z.array(animation).default([]),
    metadata: nodeMetadata.default({ locked: false }),
  })
  .strict()

export const themeReference = z
  .object({
    themeId: z.string().min(1),
    /** Sparse page-level token overrides. Usually empty. */
    overrides: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

/**
 * A tracking integration, declared as data.
 *
 * Never as code: the schema contains no executable JavaScript, and the renderer
 * loads each integration from its provider's allowlisted origin. See
 * docs/security.md § Scripts on Checkout Pages.
 */
export const trackingIntegration = z
  .object({
    provider: z.string().min(1).max(64),
    id: z.string().min(1).max(200),
  })
  .strict()

/**
 * How a published checkout chooses between the theme's light and dark values.
 *
 * In the settings and not in the theme, because it is not a design decision:
 * the same theme published twice may follow the visitor on one page and be
 * forced light on another — docs/theme-system.md § Dark Mode says so in as
 * many words.
 *
 * `auto` follows `prefers-color-scheme`. The other two ignore it, which is a
 * legitimate thing to want: a checkout embedded in a light host page should
 * not invert because the visitor's operating system is dark.
 */
/**
 * A way of getting the order to somebody, as the merchant configured it.
 *
 * ## Why this is a setting and not a component's props
 *
 * The Shipping Selector authors nothing — "a merchant control that listed
 * them would be a control that sets a price", as its registration puts it.
 * The methods a customer chooses between come down with the quote, and the
 * server works them out from here.
 *
 * Here rather than a table, because pricing runs against the revision the
 * renderer served and a quote is signed over its `revisionId`. Rates that
 * could move between a quote and the intent it becomes would make the
 * recomputation at intent creation disagree with the signed quote and raise
 * `PAYMENT_AMOUNT_MISMATCH`, which error-handling.md calls `critical`. A
 * safeguard against tampering would start firing on ordinary admin work.
 * Published settings cannot move: a revision is immutable.
 */
export const shippingMethod = z
  .object({
    /** Stable across edits: a quote names the method it was priced with. */
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    /** Minor units, like every other amount. */
    amount: z.number().int().nonnegative().max(100_000_000),
    /** "Arrives Tuesday", or whatever else is worth knowing. */
    description: z.string().max(200).optional(),
  })
  .strict()

export const shippingSettings = z
  .object({
    methods: z
      .array(shippingMethod)
      .min(1)
      .max(20)
      .refine((methods) => new Set(methods.map((method) => method.id)).size === methods.length, {
        message: "Two shipping methods share an id",
      }),
    /**
     * Spend this much and delivery costs nothing. Minor units, measured
     * against the subtotal **less any discount** — what the customer is
     * actually spending. Measured before the discount, a coupon would buy
     * free delivery: a merchant offering "20% off" and "free over fifty
     * pounds" did not mean to give away the postage on a £60 order reduced
     * to £40.
     *
     * A rule about the cart rather than about a method, which is why it is
     * not simply a method priced at nothing: it makes the delivery the
     * customer already chose free, keeping its name and its place in the
     * list, rather than offering them a different one.
     *
     * Meeting it frees every method rather than the cheapest. One threshold
     * cannot say "free standard, express still £9.99" — that wants a rule per
     * method, which these settings do not have.
     */
    freeOver: z.number().int().positive().max(100_000_000).optional(),
  })
  .strict()

/** One hundred per cent, in the hundredths of a per cent a rate is written in. */
export const RATE_SCALE = 10_000

/**
 * What tax to add, or what part of the price already is tax.
 *
 * ## Hundredths of a per cent
 *
 * 2000 is twenty per cent. The same convention as a percent coupon's value
 * and for the same reason: a price is stored in hundredths of a pound, so a
 * rate is stored in hundredths of a per cent, both are integers because
 * floating point near money loses pennies, and both are converted where a
 * merchant types them. Storing 20 for twenty per cent would charge a
 * hundredth of the tax due and nothing would fail.
 *
 * ## Inclusive is not a presentation choice
 *
 * Where a price already contains tax — the ordinary case wherever VAT is
 * charged — the tax is extracted from the total rather than added to it.
 * Getting it the wrong way round overcharges every customer by the rate, so
 * it is stated rather than guessed, and false rather than optional at the
 * point of use.
 *
 * ## Flat only, for now
 *
 * stripe-integration.md allows "flat or per-region rates". Per-region needs
 * to know the region, and a quote request does not carry an address yet, so
 * a rate that varied by one could not be chosen. It is left out rather than
 * written and unreachable; recorded in docs/phases.md.
 */
export const taxSettings = z
  .object({
    rate: z.number().int().nonnegative().max(RATE_SCALE),
    /** Whether the authored prices already contain this tax. */
    inclusive: z.boolean(),
  })
  .strict()

export const COLOR_MODES = ["auto", "light", "dark"] as const

export const colorMode = z.enum(COLOR_MODES)

export const pageSettings = z
  .object({
    currency: z.string().length(3).optional(),
    language: z.string().min(2).max(35).optional(),
    seo: z
      .object({
        title: z.string().max(200).optional(),
        description: z.string().max(500).optional(),
        image: assetReference.optional(),
        noIndex: z.boolean().optional(),
      })
      .strict()
      .optional(),
    favicon: assetReference.optional(),
    tracking: z.array(trackingIntegration).max(20).optional(),
    /**
     * Absent means the order is not delivered — a page selling nothing
     * physical has no shipping, and an empty list of methods would be a
     * checkout offering a choice of none.
     */
    shipping: shippingSettings.optional(),
    /** Absent means no tax is charged, which is not the same as a rate of nought. */
    tax: taxSettings.optional(),
    customCss: z.string().max(100_000).optional(),
    /**
     * Absent means `auto`. A default here rather than in the enum, so a
     * document written before this field existed reads as following the
     * visitor, which is what a checkout with a dark layer and nothing said
     * about it should do.
     */
    colorMode: colorMode.optional(),
  })
  .strict()

export const variableDefinition = z
  .object({
    /** e.g. "order.total", "customer.firstName". */
    source: z.string().min(1),
    type: z.enum(["string", "number", "currency", "date", "boolean"]),
    fallback: z.union([z.string(), z.number(), z.boolean()]).optional(),
  })
  .strict()

/** Semantic version, as `major.minor.patch`. */
export const schemaVersion = z.string().regex(/^\d+\.\d+\.\d+$/, "Expected major.minor.patch")

export const checkoutSchema = z
  .object({
    version: schemaVersion,
    projectId: z.string().min(1),
    pageId: z.string().min(1),
    theme: themeReference,
    settings: pageSettings.default({}),
    variables: z.record(z.string(), variableDefinition).default({}),
    root: nodeId,
    nodes: z.record(nodeId, node),
  })
  .strict()

export type ColorMode = z.infer<typeof colorMode>
export type Node = z.infer<typeof node>
export type NodeMetadata = z.infer<typeof nodeMetadata>
export type Visibility = z.infer<typeof visibility>
export type VisibilityCondition = z.infer<typeof visibilityCondition>
export type Animation = z.infer<typeof animation>
export type StyleProperties = z.infer<typeof styleProperties>
export type StateStyles = z.infer<typeof stateStyles>
export type ResponsiveStyles = z.infer<typeof responsiveStyles>
export type AssetReference = z.infer<typeof assetReference>
export type VariableReference = z.infer<typeof variableReference>
export type ThemeReference = z.infer<typeof themeReference>
export type TrackingIntegration = z.infer<typeof trackingIntegration>
export type ShippingMethodSetting = z.infer<typeof shippingMethod>
export type ShippingSettings = z.infer<typeof shippingSettings>
export type TaxSettings = z.infer<typeof taxSettings>
export type PageSettings = z.infer<typeof pageSettings>
export type VariableDefinition = z.infer<typeof variableDefinition>
export type CheckoutSchema = z.infer<typeof checkoutSchema>

/** What the document looks like before defaults are applied. */
export type CheckoutSchemaInput = z.input<typeof checkoutSchema>
