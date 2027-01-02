/**
 * Metrics.
 *
 * Labels are constrained by the type system, because unbounded cardinality is
 * the single most common way observability costs run away — and the failure
 * mode is a surprise invoice, not an error. Ids belong in logs and traces,
 * where storage is linear rather than combinatorial.
 *
 * See docs/observability.md.
 */

/** The only labels any metric may carry. */
export interface MetricLabels {
  environment?: string
  release?: string
  surface?: string
  /** Templated: /projects/[id], never /projects/proj_abc123. */
  route?: string
  /**
   * What a metric means by "method", which depends on the metric.
   *
   * An HTTP verb on `api_request_total` and how a customer paid — `card`,
   * `apple_pay`, `link` — on `payment_succeeded_total`. One field because
   * docs/observability.md names the label `method` in both of its tables, and
   * because a label's meaning is per metric in any store that would read it.
   *
   * On the payment side a wallet is distinguished from a typed-in card number
   * on purpose: whether wallets are being used is the question
   * § Payment Method Domains exists to answer.
   */
  method?: string
  /**
   * How far into a checkout a customer got before abandoning it.
   *
   * `paying` is the only value the server can observe: a cancelled payment
   * intent is by definition somebody who reached the payment step, and the
   * earlier stages are a browser closing a tab. Bounded by this codebase, and
   * it grows when the client-side funnel does. docs/observability.md
   * § Checkout & Payments.
   */
  stage?: string
  status_code?: string
  error_code?: string
  plan?: string
  component_type?: string
  interaction?: string
  /** Bounded by the command registry, which is a fixed list per build. */
  command_id?: string
  /** How the user reached a command: keyboard, palette, toolbar. */
  source?: string
  mode?: string
  outcome?: string
  cache?: string
  operation?: string
  model?: string
  /**
   * A Stripe event type, such as `payment_intent.succeeded`.
   *
   * Bounded by what we subscribe to rather than by Stripe's whole catalogue:
   * only a signed delivery reaches a metric, so nobody outside can invent a
   * value here. docs/observability.md § Checkout & Payments.
   */
  event_type?: string
  /**
   * Why a delivery was not processed.
   *
   * Bounded by this codebase's own refusals, which is what makes it safe —
   * every value is a branch somebody wrote.
   */
  reason?: string
  /**
   * Why a payment did not go through, as Stripe named it.
   *
   * Bounded by Stripe's own catalogue of decline and error codes, plus
   * `unknown` for a failure it did not describe. Nobody outside can add a
   * value: only a signed delivery reaches this. docs/observability.md
   * § Checkout & Payments.
   */
  decline_code?: string
  /**
   * An ISO 4217 code, lower case as Stripe writes it.
   *
   * Bounded by the currencies Stripe settles in, and by what merchants
   * actually charge in, which is far fewer. docs/observability.md
   * § Checkout & Payments.
   */
  currency?: string
}

export interface MetricSample {
  name: string
  kind: "counter" | "gauge" | "histogram"
  value: number
  labels: MetricLabels
  timestamp: number
}

export interface MetricsSink {
  record: (sample: MetricSample) => void
}

/**
 * Collects in memory, keeping the most recent `limit` samples.
 *
 * For a long-lived client. docs/observability.md § Bound every queue: "client
 * queues cap at 100 events, dropping oldest with a counter — telemetry must
 * never cause an out-of-memory condition". The editor is open for hours, so an
 * unbounded array of samples is a leak that grows with how much work somebody
 * gets done.
 *
 * The drop count is kept rather than discarded, because a sink that silently
 * loses data is worse than one that says how much: Phase 21's exporter needs
 * to know that what it drained is not everything.
 */
export function createBoundedSink(limit = 100) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`A bounded sink needs a positive integer limit, not ${limit}.`)
  }

  let samples: MetricSample[] = []
  let dropped = 0

  return {
    record: (sample: MetricSample) => {
      samples.push(sample)

      if (samples.length > limit) {
        // Oldest first. A client's most recent samples are the ones that
        // describe what the user is doing now, which is what an investigation
        // starts from.
        samples = samples.slice(samples.length - limit)
        dropped += 1
      }
    },
    samples: () => [...samples],
    /** How many were lost to the cap, since the last drain. */
    dropped: () => dropped,
    /** Takes everything and resets, for an exporter that has sent it on. */
    drain: () => {
      const taken = samples

      samples = []
      dropped = 0

      return taken
    },
  }
}

/** Collects in memory, unbounded. For a process that is not long-lived. */
export function createInMemorySink() {
  const samples: MetricSample[] = []

  return {
    record: (sample: MetricSample) => {
      samples.push(sample)
    },
    samples: () => [...samples],
    clear: () => {
      samples.length = 0
    },
  }
}

export function createMetrics(sink: MetricsSink) {
  const emit = (kind: MetricSample["kind"], name: string, value: number, labels: MetricLabels) => {
    sink.record({ name, kind, value, labels, timestamp: Date.now() })
  }

  return {
    increment: (name: string, labels: MetricLabels = {}, by = 1) =>
      emit("counter", name, by, labels),
    gauge: (name: string, value: number, labels: MetricLabels = {}) =>
      emit("gauge", name, value, labels),
    histogram: (name: string, value: number, labels: MetricLabels = {}) =>
      emit("histogram", name, value, labels),
  }
}

export type Metrics = ReturnType<typeof createMetrics>

export const metricsSink = createInMemorySink()
export const metrics: Metrics = createMetrics(metricsSink)

/**
 * Replaces an id with a placeholder so a path can be a metric label.
 * `/projects/proj_abc/pages/page_def` becomes `/projects/[id]/pages/[id]`.
 */
export function templateRoute(path: string): string {
  return path
    .split("/")
    .map((segment) =>
      /^[a-z]+_[A-Za-z0-9]{8,}$/.test(segment) || /^[0-9a-f-]{20,}$/.test(segment)
        ? "[id]"
        : segment,
    )
    .join("/")
}
