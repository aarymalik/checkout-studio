import { describe, expect, it } from "vitest"

import { createdAtIn, readEvent } from "./event"

/**
 * What the pipeline reads out of a body the signature has vouched for.
 *
 * Two properties carry it. The three fields the pipeline routes on — the id
 * it deduplicates, the type it dispatches and the account it attributes —
 * come out right, and the payload goes through whole, because the durable
 * record is of what arrived rather than of what we happened to parse.
 */

/** An event as Stripe sends one, fields we never read included. */
const DELIVERY = {
  id: "evt_1",
  object: "event",
  api_version: "2026-11-17",
  created: 1_750_000_000,
  livemode: true,
  type: "payment_intent.succeeded",
  account: "acct_merchant",
  pending_webhooks: 1,
  request: { id: "req_1", idempotency_key: "key_1" },
  data: {
    object: {
      id: "pi_1",
      object: "payment_intent",
      amount: 10_000,
      currency: "gbp",
      metadata: { pageId: "page_1", revisionId: "rev_1" },
    },
  },
}

function read(body: unknown) {
  return readEvent(JSON.stringify(body))
}

/** The delivery with one top-level field taken away. */
function without(key: keyof typeof DELIVERY): Record<string, unknown> {
  const { [key]: _removed, ...rest } = DELIVERY

  return rest
}

describe("readEvent", () => {
  it("reads what the pipeline routes on", () => {
    const outcome = read(DELIVERY)

    expect(outcome.ok).toBe(true)
    expect(outcome.ok && outcome.event.id).toBe("evt_1")
    expect(outcome.ok && outcome.event.type).toBe("payment_intent.succeeded")
    expect(outcome.ok && outcome.event.account).toBe("acct_merchant")
  })

  it("carries the payload through whole", () => {
    // Including every field it does not read. The durable record is of what
    // arrived, and one missing the fields nobody thought to name is not a
    // record.
    const outcome = read(DELIVERY)

    expect(outcome.ok && outcome.event.payload).toEqual(DELIVERY)
  })

  describe("the account", () => {
    it("is null on an event about the platform itself", () => {
      const outcome = read(without("account"))

      expect(outcome).toEqual({
        ok: true,
        event: {
          id: "evt_1",
          type: "payment_intent.succeeded",
          account: null,
          payload: without("account"),
          createdAt: new Date(1_750_000_000_000),
        },
      })
    })

    it("is null when it arrives written as null", () => {
      const outcome = read({ ...DELIVERY, account: null })

      expect(outcome.ok && outcome.event.account).toBeNull()
    })

    it("is refused when it arrives empty", () => {
      expect(read({ ...DELIVERY, account: "" })).toEqual({ ok: false, reason: "malformed" })
    })

    it("is refused when it is not a string", () => {
      expect(read({ ...DELIVERY, account: 7 })).toEqual({ ok: false, reason: "malformed" })
    })
  })

  describe("a body that is not JSON", () => {
    it("is unreadable", () => {
      expect(readEvent("{not json")).toEqual({ ok: false, reason: "unreadable" })
    })

    it("is unreadable when it is empty", () => {
      expect(readEvent("")).toEqual({ ok: false, reason: "unreadable" })
    })
  })

  describe("JSON that is not an event", () => {
    it("refuses null", () => {
      expect(readEvent("null")).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses an array", () => {
      expect(read([DELIVERY])).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses one that does not say it is an event", () => {
      expect(read(without("object"))).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses another kind of Stripe object", () => {
      // A charge posted to the endpoint is signed by the same secret as an
      // event and is not one.
      expect(read({ ...DELIVERY, object: "charge" })).toEqual({ ok: false, reason: "malformed" })
    })
  })

  describe("an event missing what it is routed on", () => {
    it("refuses one with no id", () => {
      expect(read(without("id"))).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses an empty id", () => {
      expect(read({ ...DELIVERY, id: "" })).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses an id longer than an index should hold", () => {
      expect(read({ ...DELIVERY, id: "e".repeat(256) })).toEqual({
        ok: false,
        reason: "malformed",
      })
    })

    it("accepts one as long as that limit allows", () => {
      expect(read({ ...DELIVERY, id: "e".repeat(255) }).ok).toBe(true)
    })

    it("refuses one with no type", () => {
      expect(read(without("type"))).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses a type that is not a string", () => {
      expect(read({ ...DELIVERY, type: ["payment_intent.succeeded"] })).toEqual({
        ok: false,
        reason: "malformed",
      })
    })
  })

  describe("an event with no resource attached", () => {
    it("refuses one with no data", () => {
      expect(read(without("data"))).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses data with no object in it", () => {
      expect(read({ ...DELIVERY, data: { previous_attributes: {} } })).toEqual({
        ok: false,
        reason: "malformed",
      })
    })

    it("refuses a resource that is not an object", () => {
      expect(read({ ...DELIVERY, data: { object: "pi_1" } })).toEqual({
        ok: false,
        reason: "malformed",
      })
    })

    it("keeps everything beside the resource", () => {
      // `previous_attributes` is how an `account.updated` says what changed.
      const changed = {
        ...DELIVERY,
        data: { object: { id: "acct_merchant" }, previous_attributes: { charges_enabled: false } },
      }

      const outcome = read(changed)

      expect(outcome.ok && outcome.event.payload).toEqual(changed)
    })
  })
})

/**
 * When Stripe made the event.
 *
 * The start of `webhook_lag_ms`, which docs/observability.md calls the
 * highest-value metric in the system because it rises before anything else
 * visibly breaks. Two things have to hold: the stamp comes through as a real
 * moment, and a body without a usable one is still processed — a payment
 * notification is not worth refusing over a measurement.
 */
describe("the moment an event was made", () => {
  it("comes through as the instant Stripe stamped, from seconds", () => {
    const outcome = read(DELIVERY)

    expect(outcome.ok && outcome.event.createdAt).toStrictEqual(new Date(1_750_000_000_000))
  })

  it("is null when Stripe sent no stamp, and the event is still read", () => {
    const outcome = read(without("created"))

    expect(outcome.ok).toBe(true)
    expect(outcome.ok && outcome.event.createdAt).toBeNull()
  })

  /*
   * Null rather than a fallback to now. A missing stamp read as zero lag is
   * the one answer that would make a backlog invisible, which is the entire
   * thing the metric exists to see coming.
   */
  it("is null rather than now when the stamp is unusable", () => {
    for (const created of [0, -1, 1.5, "1750000000", null]) {
      const outcome = read({ ...DELIVERY, created })

      expect(outcome.ok).toBe(true)
      expect(outcome.ok && outcome.event.createdAt).toBeNull()
    }
  })
})

/**
 * The same question asked of a payload we stored earlier.
 *
 * The retry path rebuilds an event from the bytes it kept, and `createdAt` has
 * to mean the same thing there as on a fresh delivery. Writing null because
 * the column does not exist would turn "Stripe did not say" into "we did not
 * keep it", which a reader cannot tell apart afterwards.
 */
describe("the moment a stored event was made", () => {
  it("reads the stamp back out of a stored payload", () => {
    expect(createdAtIn(DELIVERY)).toStrictEqual(new Date(1_750_000_000_000))
  })

  it("is null when the stored payload never had one", () => {
    expect(createdAtIn(without("created"))).toBeNull()
  })

  /*
   * These bytes were accepted once already. Refusing them now would strand a
   * delivery over a timestamp nothing depends on.
   */
  it("is null rather than a throw for a payload that is not an event at all", () => {
    expect(createdAtIn({})).toBeNull()
    expect(createdAtIn({ created: "soon" })).toBeNull()
    expect(createdAtIn({ created: Number.NaN })).toBeNull()
  })

  it("agrees with what readEvent decided, for the same body", () => {
    const outcome = read(DELIVERY)

    expect(createdAtIn(DELIVERY)).toStrictEqual(outcome.ok ? outcome.event.createdAt : undefined)
  })
})
