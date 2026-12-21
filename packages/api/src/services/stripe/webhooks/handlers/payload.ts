/**
 * The one thing every handler reads out of an event body.
 *
 * Stripe wraps the object an event is about in `data.object`, whatever kind
 * it is, so an intent and a charge are found the same way. Shared rather
 * than written twice because the defensiveness is the whole of it: these
 * bytes arrive from outside, and a handler that assumed the shape would
 * throw a TypeError where it meant to say "this is not an event I can act
 * on".
 *
 * Only the id is taken. Everything else about the object is retrieved from
 * Stripe, per § Order Creation, and an identifier is the one thing a
 * photograph cannot get wrong — it is used as a key against our own
 * columns, so a wrong one finds nothing rather than writing something.
 */
export function objectIdIn(payload: Record<string, unknown>): string | null {
  const data = payload["data"]
  if (typeof data !== "object" || data === null) return null

  const object = (data as Record<string, unknown>)["object"]
  if (typeof object !== "object" || object === null) return null

  const id = (object as Record<string, unknown>)["id"]

  return typeof id === "string" && id !== "" ? id : null
}
