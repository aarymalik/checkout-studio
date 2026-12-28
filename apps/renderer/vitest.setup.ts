/**
 * A valid test environment.
 *
 * The application's env module validates at import time, so these must be set
 * before any module under test is imported. Vitest runs setup files first.
 */
// Assigned together rather than one at a time: NODE_ENV is typed readonly,
// and a cast per line would be five casts saying the same thing.
Object.assign(process.env, {
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://localhost:5432/checkout_studio_test",
  REDIS_URL: "redis://localhost:6379",
  // The proxy reads over HTTP. tests/redis-rest-shim.test.ts binds this port
  // and speaks Upstash's protocol to the Redis above.
  UPSTASH_REDIS_REST_URL: "http://localhost:8089",
  UPSTASH_REDIS_REST_TOKEN: "test-token",
  AUTH_SESSION_SECRET: "test-session-secret-at-least-32-bytes-long",
  QUOTE_SIGNING_SECRET: "test-quote-signing-secret-at-least-32-bytes",
  RESEND_API_KEY: "re_test_key",
  EMAIL_FROM: "noreply@example.test",
  ASSET_BASE_URL: "http://localhost:9000/checkout-assets",
  STRIPE_SECRET_KEY: "sk_test_stripe",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_stripe",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  WEBHOOK_RETRY_SECRET: "test-webhook-retry-secret-at-least-32-bytes",
  STRIPE_WEBHOOK_SECRET_BILLING: "whsec_test_billing",
})
