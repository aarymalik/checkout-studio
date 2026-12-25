import { z } from "zod"

import type { NodeEnv } from "./stripe"

/**
 * The mail credential.
 *
 * Resend has no test key and no live key, so there is nothing here like the
 * guard `stripeSecretKey` puts on `sk_live_…`. What there is instead is the
 * placeholder in .env.example, which a fresh clone carries so that somebody
 * can sign up on a laptop with no vendor account: `sendsNoMail` reads it and
 * the sender writes the message to the log.
 *
 * That is the right answer on a laptop and the wrong one in production, where
 * it means a password reset nobody receives and a chargeback notice that
 * reaches the merchant nowhere — both while every page goes on serving, which
 * is what makes it the kind of mistake that survives a deploy.
 */

/**
 * Whether this key makes the sender write to the log instead.
 *
 * One predicate, three readers: the schema below refuses it in production,
 * `senderFor` chooses the sender by it, and the deep health endpoint reports
 * it as degraded. Two of those are a safety claim about the third, so they
 * cannot be allowed to drift.
 *
 * A substring, which means a real key containing the marker would be refused.
 * Nine lowercase characters in a key of about thirty, so it is vanishingly
 * unlikely, and what it costs is a deployment that refuses to start with the
 * variable named — while matching .env.example exactly would stop catching
 * the variants somebody actually types.
 */
export function sendsNoMail(apiKey: string): boolean {
  return apiKey.includes("replaceme") || apiKey.length === 0
}

export function resendApiKey(nodeEnv: NodeEnv) {
  return z
    .string()
    .min(1)
    .refine(
      (key) => nodeEnv !== "production" || !sendsNoMail(key),
      "a placeholder key writes mail to the log, which production may not do",
    )
}
