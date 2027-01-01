import { z } from "zod"

/**
 * Reading a verified delivery into the event it claims to be.
 *
 * Step 3 of docs/stripe-integration.md § Verification Pipeline needs
 * `event.account`, step 5 needs `event.id`, and step 6 persists the whole
 * thing. None of them can read a string, so something has to turn the bytes
 * the signature covered into fields — carefully, because a valid signature
 * says who sent the bytes and nothing whatever about what is inside them.
 *
 * ## Verified is not the same as well-formed
 *
 * The signature proves Stripe wrote this body. It does not prove the body is
 * an event, that its id is a string, or that it has a resource attached. A
 * proxy in front of us, a dashboard test fixture, or a Stripe API version we
 * have not seen can all produce signed bytes that are not what the pipeline
 * expects, and `event.id.slice` crashing inside a handler is a worse way to
 * find that out than a refusal here.
 *
 * ## The payload travels whole
 *
 * `payload` is the parsed body with nothing removed, because step 6 stores a
 * durable record of what arrived and a record missing the fields nobody
 * thought to name is not a record. Only the three fields the pipeline itself
 * reads are lifted out; each handler parses the resource it knows about,
 * which is the only place the shape of a payment intent or an account is
 * actually understood.
 *
 * ## What is deliberately not read
 *
 * `livemode`. A test event and a live event are signed with different
 * endpoint secrets, and a production deployment holds only the live one, so
 * the modes are already separated by the thing that cannot be forged. A
 * second check against a field inside the payload would add nothing and
 * would read as though the first were not trusted.
 *
 * `created`. The age of a delivery is the signature's timestamp, which is
 * covered by the digest. `created` is not, and a record that used it would
 * be keeping a time its sender could choose.
 */

/**
 * Long enough for anything Stripe issues, short enough to bound an index.
 *
 * Event ids and account ids are around thirty characters and event types
 * around forty. The limit is not a defence — the signature already proved
 * who wrote these — but a field that unexpectedly holds a megabyte should
 * stop here rather than in a database.
 */
const MAXIMUM_FIELD_LENGTH = 255

const identifier = z.string().min(1).max(MAXIMUM_FIELD_LENGTH)

/*
 * Loose, because Stripe adds fields and this is its object, not ours. The
 * bundle parsers next door are strict for the opposite reason: a bundle with
 * an unexpected key in it was written by something that is not us.
 */
const envelope = z.looseObject({
  id: identifier,
  /** Stripe stamps every event with this. Anything else is not one. */
  object: z.literal("event"),
  type: identifier,
  /**
   * The connected account the event belongs to.
   *
   * Absent on the platform's own events. Read as either absent or null,
   * because "no account" has been written both ways by enough APIs that
   * insisting on one of them is a refusal waiting to happen.
   */
  account: identifier.nullish(),
  /*
   * `created` is deliberately not declared here, though the envelope is loose
   * and so carries it through. Validating it would put the timestamp on the
   * critical path: a body whose `created` was junk would fail the whole parse
   * and be refused as malformed, which is a payment notification rejected over
   * a measurement. `createdAtIn` reads it afterwards, where a bad value costs
   * one uncounted sample and nothing else.
   */
  /** Every Stripe event carries its resource. One that does not is not usable. */
  data: z.looseObject({ object: z.looseObject({}) }),
})

export interface StripeEvent {
  /** `evt_…`. What step 5 deduplicates on, permanently. */
  id: string
  /** `payment_intent.succeeded` and the rest of the handled set. */
  type: string
  /** The merchant this happened to, or null for an event about the platform. */
  account: string | null
  /** The body as it arrived, parsed and whole, for the durable record. */
  payload: Record<string, unknown>
  /**
   * When Stripe made it, or null when it did not say.
   *
   * The start of `webhook_lag_ms`. Null rather than a fallback to now,
   * because a missing stamp read as zero lag is the one answer that would
   * make a backlog invisible — which is the entire thing that metric exists
   * to see coming.
   */
  createdAt: Date | null
}

export type EventRefusal =
  /** Not JSON at all. */
  | "unreadable"
  /** JSON, but not an event we can route. */
  | "malformed"

export type EventOutcome = { ok: true; event: StripeEvent } | { ok: false; reason: EventRefusal }

/**
 * Parses a body the signature has already vouched for.
 *
 * The two refusals are separated for the log, as the signature's three are.
 * Unreadable means something upstream mangled the body or we were handed the
 * wrong bytes; malformed means Stripe sent something this pipeline does not
 * understand, which is what an API version moving under us looks like.
 *
 * Never call this before `verifySignature`. Parsing first is how a route
 * ends up verifying a re-serialized body, which can never match.
 */
/**
 * When Stripe made the event a payload describes, or null.
 *
 * The one reader, used by `readEvent` on a fresh delivery and by the retry
 * path on a payload it stored earlier. `createdAt` has to mean the same thing
 * in both: writing null in the retry because no column holds it would turn
 * "Stripe did not say" into "we did not keep it", and nothing downstream could
 * tell those apart.
 *
 * Outside the envelope, and that is the point. A timestamp validated as part
 * of the parse would be on the critical path — a junk `created` would fail the
 * whole body and refuse a payment notification over a measurement. Here a bad
 * value costs one uncounted sample.
 */
export function createdAtIn(payload: Record<string, unknown>): Date | null {
  const created = payload["created"]

  // The `typeof` is what narrows `unknown` for TypeScript; `Number.isInteger`
  // is not a type guard. At runtime it is redundant, since that call is false
  // for everything that is not a number.
  if (typeof created !== "number" || !Number.isInteger(created) || created <= 0) return null

  return new Date(created * 1_000)
}

export function readEvent(payload: string): EventOutcome {
  let parsed: unknown

  try {
    parsed = JSON.parse(payload)
  } catch {
    return { ok: false, reason: "unreadable" }
  }

  const result = envelope.safeParse(parsed)
  if (!result.success) return { ok: false, reason: "malformed" }

  return {
    ok: true,
    event: {
      id: result.data.id,
      type: result.data.type,
      account: result.data.account ?? null,
      payload: result.data,
      createdAt: createdAtIn(result.data),
    },
  }
}
