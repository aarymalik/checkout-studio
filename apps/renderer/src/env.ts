import {
  createEnv,
  NODE_ENVS,
  resendApiKey,
  stripePublishableKey,
  stripeSecretKey,
  stripeWebhookSecret,
} from "@checkout-studio/utils"
import { z } from "zod"

/**
 * The published checkout's environment contract.
 *
 * Deliberately smaller than the Studio's: this application serves customers,
 * and every credential it holds is one more thing exposed on the path that
 * handles payments.
 */
const nodeEnv = z.enum(NODE_ENVS).catch("development").parse(process.env.NODE_ENV)

const schema = z
  .object({
    NODE_ENV: z.enum(NODE_ENVS).default("development"),
    APP_URL: z.string().url(),
    /** Set by the deployment pipeline; reported by the health endpoint. */
    APP_VERSION: z.string().default("0.0.0"),

    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),

    /**
     * Redis over HTTP, for the proxy.
     *
     * `REDIS_URL` above is a socket, and the proxy cannot hold one: it runs
     * before the application and may be deployed apart from it. It reads the
     * embed allowlist over this instead, which in production is Upstash and
     * locally is `scripts/redis-rest-shim.mjs` in front of the same Redis.
     *
     * Both point at one Redis. Two endpoints, one set of keys.
     */
    UPSTASH_REDIS_REST_URL: z.string().url(),
    UPSTASH_REDIS_REST_TOKEN: z.string().min(1),

    /**
     * Where a browser fetches an asset from: a CDN, or the bucket itself.
     *
     * The base and not the credentials. Serving a checkout means saying where an
     * image is, which needs neither key — and this application holds as few as
     * it can, because every one is a credential on the path that handles
     * payments. Writing an object is the Studio's job.
     *
     * Required in production, and defaulted to `APP_URL` outside it. With no
     * bucket configured the Studio writes uploads into its own `public`, and
     * both applications read this one file — so the default is the Studio's
     * origin, which is where those objects actually are.
     */
    ASSET_BASE_URL: nodeEnv === "production" ? z.string().url() : z.string().url().optional(),

    /**
     * What a quote is signed with, so it cannot come back altered.
     *
     * Thirty-two characters is the floor the signing module keeps as well,
     * because a key short enough to guess produces signatures anybody can
     * forge and everything goes on looking as though it works.
     */
    QUOTE_SIGNING_SECRET: z.string().min(32),

    /**
     * Transactional email: the chargeback notice, and nothing else.
     *
     * The one credential here that is not about taking a payment, and the
     * reason is where Stripe delivers. § Disputes asks for the merchant to be
     * told "immediately" that their money has been taken back, and the event
     * that says so arrives at this application's webhook endpoint, inside an
     * `after` callback that has to finish on its own. Handing the message to
     * the Studio instead would put a second service — and a second thing that
     * can be down — between a chargeback and the person who has days to
     * answer it.
     *
     * Nothing a customer typed goes out over it. The recipient is the
     * merchant's own account address, which is why this key being here does
     * not widen what a published checkout can leak.
     *
     * A placeholder key writes the message to the log rather than sending it,
     * which is what a fresh clone has and what `senderFor` decides. Production
     * may not carry one: a chargeback notice nobody receives is worse than a
     * deployment that refuses to start.
     */
    RESEND_API_KEY: resendApiKey(nodeEnv),
    EMAIL_FROM: z.string().email(),

    /**
     * What our own retry endpoint checks before it does any work.
     *
     * Everything else at `/api/webhooks/stripe` is authenticated by Stripe's
     * signature, which cannot work here: the caller is our scheduler, it has
     * no Stripe key, and there is no event to sign. So the endpoint is behind
     * a secret we chose, offered as a bearer token and compared in constant
     * time.
     *
     * Thirty-two characters for the same reason as `QUOTE_SIGNING_SECRET`: a
     * secret short enough to guess leaves an endpoint that drains the payment
     * backlog open to anybody, and goes on looking as though it works.
     *
     * Required everywhere, including development, because a route that falls
     * back to "no secret configured, let it through" is the single mistake
     * this variable exists to make impossible.
     */
    WEBHOOK_RETRY_SECRET: z.string().min(32),

    STRIPE_SECRET_KEY: stripeSecretKey(nodeEnv),
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: stripePublishableKey(nodeEnv),
    STRIPE_WEBHOOK_SECRET: stripeWebhookSecret,
  })
  .transform((env) => ({ ...env, ASSET_BASE_URL: env.ASSET_BASE_URL ?? env.APP_URL }))

export type Env = z.infer<typeof schema>

let cached: Env | undefined

/**
 * The validated environment.
 *
 * Validation is lazy and cached so that a production build does not require
 * runtime secrets. It still fails at *startup* rather than mid-request,
 * because instrumentation.ts calls this when the server boots.
 */
export function getEnv(): Env {
  cached ??= createEnv(schema, process.env)
  return cached
}

/** Test seam: forget the cached environment so a new one can be validated. */
export function resetEnvForTesting(): void {
  cached = undefined
}
