import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { PreviewDialog } from "./PreviewDialog"
import { expectNoViolations } from "../../../tests/axe"

/**
 * Showing a draft to somebody who cannot sign in.
 *
 * The thing worth most of this file is that a link is shown once. The
 * database holds a hash, so nothing can show an old one again — which is
 * right and surprising, and a dialog that did not say so would send
 * somebody hunting for a copy button that cannot exist.
 */

interface Call {
  url: string
  method: string
  body: unknown
}

const DAY = 24 * 60 * 60 * 1000

function links(now: number) {
  return {
    links: [
      {
        id: "pvt_live",
        createdAt: new Date(now - DAY).toISOString(),
        expiresAt: new Date(now + DAY).toISOString(),
        revokedAt: null,
      },
      {
        id: "pvt_stopped",
        createdAt: new Date(now - 2 * DAY).toISOString(),
        expiresAt: new Date(now + DAY).toISOString(),
        revokedAt: new Date(now - DAY).toISOString(),
      },
      {
        id: "pvt_expired",
        createdAt: new Date(now - 9 * DAY).toISOString(),
        expiresAt: new Date(now - DAY).toISOString(),
        revokedAt: null,
      },
    ],
  }
}

describe("PreviewDialog", () => {
  let calls: Call[]
  let answers: Array<{ ok: boolean; payload?: unknown; message?: string }>
  let now: number

  function renderDialog() {
    return render(
      <PreviewDialog pageId="pag_1" pageTitle="Checkout" open onOpenChange={() => undefined} />,
    )
  }

  beforeEach(() => {
    calls = []
    now = Date.now()
    answers = []

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: init?.body === undefined ? undefined : JSON.parse(init.body),
        })

        const answer = answers.shift() ?? { ok: true, payload: links(now) }
        const envelope = answer.ok
          ? { success: true, data: answer.payload ?? {}, error: null, meta: {} }
          : {
              success: false,
              data: null,
              error: { code: "CONFLICT", message: answer.message },
              meta: {},
            }

        return new Response(JSON.stringify(envelope), {
          headers: { "content-type": "application/json" },
          status: answer.ok ? 200 : 409,
        })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("says what each link is doing", async () => {
    renderDialog()

    expect(await screen.findByText(/Works until/u)).toBeInTheDocument()
    expect(screen.getByText("Stopped")).toBeInTheDocument()
    expect(screen.getByText("Expired")).toBeInTheDocument()
  })

  it("offers to stop only the link that still works", async () => {
    renderDialog()

    await screen.findByText(/Works until/u)

    // Stopping an expired or already-stopped link is an offer to do
    // nothing, dressed as an action.
    expect(screen.getAllByRole("button", { name: /^Stop the link/u })).toHaveLength(1)
  })

  it("shows a new link and says it will not be shown again", async () => {
    renderDialog()
    await screen.findByText(/Works until/u)

    answers = [
      {
        ok: true,
        payload: {
          link: {
            id: "pvt_new",
            url: "https://checkout.example.com/preview/a-secret",
            expiresAt: new Date(now + 3 * DAY).toISOString(),
          },
        },
      },
      { ok: true, payload: links(now) },
    ]

    await userEvent.click(screen.getByRole("button", { name: "New link" }))

    expect(
      await screen.findByText("https://checkout.example.com/preview/a-secret"),
    ).toBeInTheDocument()
    /*
     * Said at the moment it is true. The alternative is somebody closing
     * this and coming back for a copy button that cannot exist.
     */
    expect(screen.getByText(/not shown again/u)).toBeInTheDocument()
  })

  it("never shows a URL for a link it merely lists", async () => {
    renderDialog()

    await screen.findByText(/Works until/u)

    // The list knows a link exists and not what it says.
    expect(screen.queryByText(/\/preview\//u)).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Copy link/u })).not.toBeInTheDocument()
  })

  it("copies the one it is showing", async () => {
    const writeText = vi.fn(async (_text: string) => undefined)

    vi.stubGlobal("navigator", { clipboard: { writeText } })

    renderDialog()
    await screen.findByText(/Works until/u)

    answers = [
      {
        ok: true,
        payload: {
          link: {
            id: "pvt_new",
            url: "https://checkout.example.com/preview/a-secret",
            expiresAt: new Date(now + 3 * DAY).toISOString(),
          },
        },
      },
      { ok: true, payload: links(now) },
    ]

    await userEvent.click(screen.getByRole("button", { name: "New link" }))
    await screen.findByText("https://checkout.example.com/preview/a-secret")
    await userEvent.click(screen.getByRole("button", { name: /Copy link/u }))

    expect(writeText).toHaveBeenCalledWith("https://checkout.example.com/preview/a-secret")
  })

  it("stops a link and reloads the list", async () => {
    renderDialog()
    await screen.findByText(/Works until/u)

    answers = [
      { ok: true, payload: { changed: true } },
      { ok: true, payload: links(now) },
    ]

    await userEvent.click(screen.getByRole("button", { name: /^Stop the link/u }))

    await waitFor(() => {
      expect(calls.some((call) => call.method === "DELETE")).toBe(true)
    })
    expect(calls.find((call) => call.method === "DELETE")?.url).toBe("/api/preview-tokens/pvt_live")
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(2)
  })

  it("says so when stopping fails", async () => {
    renderDialog()
    await screen.findByText(/Works until/u)

    answers = [{ ok: false, message: "This link no longer exists." }]

    await userEvent.click(screen.getByRole("button", { name: /^Stop the link/u }))

    expect(await screen.findByText("This link no longer exists.")).toBeInTheDocument()
  })

  it("says so when a page has no links", async () => {
    answers = [{ ok: true, payload: { links: [] } }]

    renderDialog()

    expect(await screen.findByText(/No links yet/u)).toBeInTheDocument()
  })

  it("has no accessibility violations", async () => {
    const { container } = renderDialog()

    await screen.findByText(/Works until/u)
    await expectNoViolations(container)
  })
})
