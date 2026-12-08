import { describe, expect, it } from "vitest"

import { authorizeUrl, connectRedirectUri } from "./authorize"

/**
 * The URL a merchant is sent to.
 *
 * Everything here is a parameter Stripe reads, so the tests are mostly that
 * each one is present and spelled as Stripe spells it — a scope of
 * `read-write` or a `responseType` is a flow that fails at the far end, with
 * a message about our platform rather than about the typo.
 */

const OPTIONS = {
  clientId: "ca_test123",
  state: "a-nonce.a-signature",
  redirectUri: "https://studio.example/api/stripe/connect/callback",
}

describe("the authorize URL", () => {
  it("goes to Stripe's Connect endpoint", () => {
    expect(authorizeUrl(OPTIONS).startsWith("https://connect.stripe.com/oauth/authorize?")).toBe(
      true,
    )
  })

  it("asks for a code, read_write, and carries the state", () => {
    const url = new URL(authorizeUrl(OPTIONS))

    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("scope")).toBe("read_write")
    expect(url.searchParams.get("client_id")).toBe("ca_test123")
    expect(url.searchParams.get("state")).toBe("a-nonce.a-signature")
  })

  it("names where to come back to, rather than leaving Stripe to choose", () => {
    // Stripe falls back to the platform's default, which is one
    // environment's URL and there is more than one.
    expect(new URL(authorizeUrl(OPTIONS)).searchParams.get("redirect_uri")).toBe(
      OPTIONS.redirectUri,
    )
  })

  it("escapes a state that contains what base64url contains", () => {
    const state = "abc-_123.deadbeef"

    const url = new URL(authorizeUrl({ ...OPTIONS, state }))

    expect(url.searchParams.get("state")).toBe(state)
  })

  it("escapes a redirect that carries a query of its own", () => {
    const redirectUri = "https://studio.example/cb?from=connect&next=/settings"

    const url = new URL(authorizeUrl({ ...OPTIONS, redirectUri }))

    // Pasted in unescaped, `&next=` would become a parameter of the
    // authorize URL rather than part of the redirect.
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUri)
    expect(url.searchParams.get("next")).toBeNull()
  })
})

describe("where Stripe sends a merchant back", () => {
  it("is this application's own callback", () => {
    expect(connectRedirectUri("https://studio.example")).toBe(
      "https://studio.example/api/stripe/connect/callback",
    )
  })

  it("does not inherit a path from the origin it was given", () => {
    expect(connectRedirectUri("https://studio.example/dashboard")).toBe(
      "https://studio.example/api/stripe/connect/callback",
    )
  })

  it("is absolute, whatever path the origin was given with", () => {
    /*
     * Without a leading slash the path resolves against the base's own
     * directory, which is the same answer for an origin and a different one
     * for anything ending in a slash. Stripe only accepts a redirect it
     * already knows, so the wrong one is a flow that dies at the far end
     * with a message about our platform.
     */
    expect(connectRedirectUri("https://studio.example/app/")).toBe(
      "https://studio.example/api/stripe/connect/callback",
    )
  })

  it("keeps a port, which development has and production does not", () => {
    expect(connectRedirectUri("http://localhost:3002")).toBe(
      "http://localhost:3002/api/stripe/connect/callback",
    )
  })
})
