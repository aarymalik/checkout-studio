import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { DomainsDialog } from "./DomainsDialog"
import { expectNoViolations } from "../../../tests/axe"

/**
 * Serving a checkout from the merchant's own domain.
 *
 * What these hold is the dialog's half of three decisions: that the record
 * shown is the one the server sent, that a check finding nothing is not
 * presented as a failure, and that a refusal about the hostname lands under
 * the box while a plan limit does not.
 */

interface Call {
  url: string
  method: string
  body: unknown
}

type Answer =
  | { ok: true; payload: unknown }
  | {
      ok: false
      /** The envelope's own message, which is not always the one to show. */
      message: string
      detail?: { path: string; message: string }
    }

function record(hostname: string, token: string) {
  return {
    type: "TXT",
    name: `_checkout-studio.${hostname}`,
    value: `checkout-studio-verification=${token}`,
  }
}

const WAITING = {
  id: "dom_1",
  hostname: "pay.example.com",
  verified: false,
  sslStatus: "pending" as const,
  record: record("pay.example.com", "tok_1"),
}

const LIVE = {
  id: "dom_2",
  hostname: "checkout.example.com",
  verified: true,
  sslStatus: "issued" as const,
  record: record("checkout.example.com", "tok_2"),
}

describe("DomainsDialog", () => {
  let calls: Call[]
  let answers: Answer[]
  let listed: readonly unknown[]

  function renderDialog() {
    return render(
      <DomainsDialog projectId="prj_one" projectName="Acme" open onOpenChange={() => undefined} />,
    )
  }

  beforeEach(() => {
    calls = []
    listed = [WAITING, LIVE]
    answers = []

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: init?.body === undefined ? undefined : JSON.parse(init.body),
        })

        const answer: Answer = answers.shift() ?? { ok: true, payload: { domains: listed } }
        const envelope = answer.ok
          ? { success: true, data: answer.payload, error: null, meta: {} }
          : {
              success: false,
              data: null,
              error: {
                code: "VALIDATION_ERROR",
                message: answer.message,
                details:
                  answer.detail === undefined
                    ? undefined
                    : [
                        {
                          path: answer.detail.path,
                          code: "invalid",
                          message: answer.detail.message,
                        },
                      ],
              },
              meta: {},
            }

        return new Response(JSON.stringify(envelope), {
          headers: { "content-type": "application/json" },
          status: answer.ok ? 200 : 422,
        })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("lists the project's domains", async () => {
    renderDialog()

    expect(await screen.findByText("pay.example.com")).toBeInTheDocument()
    expect(screen.getByText("checkout.example.com")).toBeInTheDocument()
  })

  it("says where checkouts are served from until one is added", async () => {
    listed = []

    renderDialog()

    expect(await screen.findByText(/served from our domain/iu)).toBeInTheDocument()
  })

  describe("the record to create", () => {
    it("shows both halves of the server's record", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      /*
       * Exactly what the server sent. Rebuilding the string from a token
       * would duplicate the two prefixes that make a value ours, and the
       * copy that does the checking is the other one.
       */
      expect(screen.getByText("_checkout-studio.pay.example.com")).toBeInTheDocument()
      expect(screen.getByText("checkout-studio-verification=tok_1")).toBeInTheDocument()
    })

    it("names the record type rather than assuming TXT", async () => {
      listed = [{ ...WAITING, record: { ...WAITING.record, type: "CNAME" } }]

      renderDialog()

      expect(await screen.findByText(/Create this CNAME record/iu)).toBeInTheDocument()
    })

    it("stops showing it once the domain is verified", async () => {
      listed = [LIVE]

      renderDialog()
      await screen.findByText("checkout.example.com")

      // There is nothing left to do with it, and a record still on screen
      // reads as a step outstanding.
      expect(screen.queryByText(/Create this/iu)).not.toBeInTheDocument()
    })

    it("copies either half on its own", async () => {
      const writeText = vi.fn(async (_text: string) => undefined)

      vi.stubGlobal("navigator", { clipboard: { writeText } })

      renderDialog()
      await screen.findByText("pay.example.com")

      // A DNS panel has two boxes, so one button copying both would be a
      // string nobody can paste anywhere.
      await userEvent.click(screen.getByLabelText("Copy the record value for pay.example.com"))

      expect(writeText.mock.calls[0]?.[0]).toBe("checkout-studio-verification=tok_1")
    })
  })

  describe("what a verified domain is doing", () => {
    it("says it is serving once the certificate is issued", async () => {
      listed = [LIVE]

      renderDialog()

      expect(await screen.findByText(/Serving over HTTPS/iu)).toBeInTheDocument()
    })

    it("says a certificate is on its way", async () => {
      listed = [{ ...LIVE, sslStatus: "pending" }]

      renderDialog()

      expect(await screen.findByText(/Certificate being issued/iu)).toBeInTheDocument()
    })

    it("offers the remedy that actually retries a failed certificate", async () => {
      listed = [{ ...LIVE, sslStatus: "failed" }]

      renderDialog()

      /*
       * Verifying sets the certificate back to pending, so checking the
       * record again is a real second attempt rather than advice that
       * does nothing.
       */
      expect(await screen.findByText(/Check the record again/iu)).toBeInTheDocument()
    })
  })

  describe("adding one", () => {
    it("sends what was typed and reloads from the server", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      await userEvent.type(screen.getByLabelText("Add a domain"), "pay.example.com")
      await userEvent.click(screen.getByRole("button", { name: "Add" }))

      await waitFor(() => {
        expect(calls.some((call) => call.method === "POST")).toBe(true)
      })

      expect(calls.find((call) => call.method === "POST")?.body).toEqual({
        hostname: "pay.example.com",
      })
      // The row the server stored is the truth about what it will serve.
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(2)
    })

    it("puts a refusal about the hostname under the box", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [
        {
          ok: false,
          message: "Check the highlighted fields.",
          detail: { path: "hostname", message: "A domain cannot include a path." },
        },
      ]

      await userEvent.type(screen.getByLabelText("Add a domain"), "pay.example.com/checkout")
      await userEvent.click(screen.getByRole("button", { name: "Add" }))

      expect(await screen.findByText("A domain cannot include a path.")).toBeInTheDocument()
      // Still there to correct, rather than cleared out from under them.
      expect(screen.getByLabelText("Add a domain")).toHaveValue("pay.example.com/checkout")
    })

    it("shows a plan limit as a plan limit", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [
        {
          ok: false,
          message: "You've reached your plan limit.",
          // Billing details its own refusal against the action, not the
          // field, which is what sends this one to the envelope's message.
          detail: { path: "addCustomDomain", message: "0 of 0 used" },
        },
      ]

      await userEvent.type(screen.getByLabelText("Add a domain"), "pay.example.com")
      await userEvent.click(screen.getByRole("button", { name: "Add" }))

      expect(await screen.findByText(/reached your plan limit/iu)).toBeInTheDocument()
      // Taking the first detail whatever its path would show this instead,
      // which says nothing about what to do.
      expect(screen.queryByText("0 of 0 used")).not.toBeInTheDocument()
    })

    it("asks for nothing when the box is empty", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      await userEvent.click(screen.getByRole("button", { name: "Add" }))

      expect(calls.some((call) => call.method === "POST")).toBe(false)
    })
  })

  describe("checking the record", () => {
    it("tells somebody to wait rather than that something broke", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [{ ok: true, payload: { verified: false } }]

      await userEvent.click(
        screen.getByRole("button", { name: "Check the record for pay.example.com" }),
      )

      expect(await screen.findByText(/not visible yet/iu)).toBeInTheDocument()
      /*
       * No danger alert. This is the ordinary first attempt, and somebody
       * told it failed will go looking for what they did wrong.
       */
      expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument()
      // Nothing changed, so there is nothing to re-read.
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(1)
    })

    it("announces the wait rather than leaving it to be noticed", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [{ ok: true, payload: { verified: false } }]

      await userEvent.click(
        screen.getByRole("button", { name: "Check the record for pay.example.com" }),
      )

      expect(await screen.findByRole("status")).toHaveTextContent(/not visible yet/iu)
    })

    it("re-reads the list when the DNS agrees", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [
        { ok: true, payload: { verified: true } },
        { ok: true, payload: { domains: [{ ...WAITING, verified: true }, LIVE] } },
      ]

      await userEvent.click(
        screen.getByRole("button", { name: "Check the record for pay.example.com" }),
      )

      // The row carries the certificate's state and whether the record is
      // still worth showing, so the answer alone is not enough to draw it.
      await waitFor(() => {
        expect(calls.filter((call) => call.method === "GET")).toHaveLength(2)
      })
      expect(await screen.findByText(/Certificate being issued/iu)).toBeInTheDocument()
    })

    it("does not leave one domain's wait under another", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [{ ok: true, payload: { verified: false } }]
      await userEvent.click(
        screen.getByRole("button", { name: "Check the record for pay.example.com" }),
      )
      await screen.findByRole("status")

      answers = [
        { ok: true, payload: { verified: true } },
        { ok: true, payload: { domains: [{ ...WAITING, verified: true }, LIVE] } },
      ]
      await userEvent.click(
        screen.getByRole("button", { name: "Check the record for checkout.example.com" }),
      )

      // The notice belongs to the check that produced it. Left behind, it
      // reads as the state of a domain nobody just asked about.
      await waitFor(() => {
        expect(screen.queryByRole("status")).not.toBeInTheDocument()
      })
    })

    it("checks the domain whose button was pressed", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [{ ok: true, payload: { verified: false } }]

      await userEvent.click(
        screen.getByRole("button", { name: "Check the record for checkout.example.com" }),
      )

      await waitFor(() => {
        expect(calls.some((call) => call.method === "POST")).toBe(true)
      })
      expect(calls.find((call) => call.method === "POST")?.url).toBe("/api/domains/dom_2/verify")
    })

    it("offers it for a verified domain too", async () => {
      listed = [LIVE]

      renderDialog()
      await screen.findByText("checkout.example.com")

      /*
       * A record removed later stops verifying, and somebody who has just
       * changed their DNS needs a way to ask again.
       */
      expect(
        screen.getByRole("button", { name: "Check the record for checkout.example.com" }),
      ).toBeEnabled()
    })
  })

  describe("removing one", () => {
    it("removes the one whose button was pressed", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      await userEvent.click(screen.getByRole("button", { name: "Remove pay.example.com" }))

      await waitFor(() => {
        expect(calls.some((call) => call.method === "DELETE")).toBe(true)
      })
      expect(calls.find((call) => call.method === "DELETE")?.url).toBe("/api/domains/dom_1")
    })

    it("reports a refusal rather than dropping the row from the list", async () => {
      renderDialog()
      await screen.findByText("pay.example.com")

      answers = [{ ok: false, message: "That domain is no longer there." }]

      await userEvent.click(screen.getByRole("button", { name: "Remove pay.example.com" }))

      expect(await screen.findByText("That domain is no longer there.")).toBeInTheDocument()
      expect(screen.getByText("pay.example.com")).toBeInTheDocument()
    })
  })

  it("has no accessibility violations", async () => {
    const { container } = renderDialog()

    await screen.findByText("pay.example.com")

    await expectNoViolations(container)
  })
})
