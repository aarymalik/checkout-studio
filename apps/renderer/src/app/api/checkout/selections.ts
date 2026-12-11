import type { Selections } from "@checkout-studio/types"

/**
 * What a browser is allowed to say about a basket.
 *
 * Shared by the quote and the payment, which have to read a basket the same
 * way: the payment recomputes the quote from these, and a field one route
 * kept and the other dropped would be a recomputation that disagreed with
 * the thing it was checking.
 *
 * Rebuilt field by field rather than passed through. The pricing engine
 * reads only the node and the quantity and validates both, so an amount in
 * here changes nothing — this is where it stops being carried at all,
 * before it can reach a log or whatever is written next.
 */
export function selectionsIn(value: unknown): Selections | null {
  if (typeof value !== "object" || value === null) return null

  const raw = value as Record<string, unknown>

  if (!Array.isArray(raw["items"]) || !Array.isArray(raw["bumps"])) return null

  const items = raw["items"].map((item: unknown) => {
    const entry = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>

    /*
     * Rebuilt field by field rather than passed through. An item carrying a
     * `unitAmount` would be ignored by the pricing engine anyway, and this
     * is where it stops being carried at all.
     */
    return {
      nodeId: typeof entry["nodeId"] === "string" ? entry["nodeId"] : "",
      quantity: typeof entry["quantity"] === "number" ? entry["quantity"] : 0,
    }
  })

  const bumps = raw["bumps"].filter((id: unknown): id is string => typeof id === "string")

  const couponCode = typeof raw["couponCode"] === "string" ? raw["couponCode"] : undefined
  const shippingMethodId =
    typeof raw["shippingMethodId"] === "string" ? raw["shippingMethodId"] : undefined

  return {
    items,
    bumps,
    ...(couponCode === undefined ? {} : { couponCode }),
    ...(shippingMethodId === undefined ? {} : { shippingMethodId }),
  }
}
