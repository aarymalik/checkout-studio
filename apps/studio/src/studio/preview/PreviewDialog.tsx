"use client"

import { Alert, Button, Dialog, DialogContent, EmptyState, Spinner } from "@checkout-studio/ui"
import { Check, Copy, Link2, Trash2 } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { post, send } from "@/lib/api-client"

/**
 * Showing a draft to somebody who cannot sign in.
 *
 * docs/api-spec.md § Create Preview Link. A merchant wants a client to
 * look at a checkout before it exists publicly, and the alternative is
 * publishing it — which is the thing they are trying not to do.
 *
 * ## A link is shown once, and the dialog has to say so
 *
 * The secret lives in the answer to making one and nowhere else: the
 * database holds its hash, so nothing can show an old link again. That is
 * the right design and it is surprising, so the surprise is spent on the
 * new link rather than on somebody hunting for a copy button that is not
 * there.
 *
 * The list is therefore about *managing* links rather than using them —
 * when each was made, whether it still works, and a way to stop one.
 *
 * ## Stopping one is the point of the list
 *
 * A link that is already out in the world cannot be unsent. Being able to
 * revoke it before it expires is the reason preview tokens are rows and
 * not signed blobs, so revoke is the action a row leads with.
 */

export interface PreviewDialogProps {
  pageId: string
  pageTitle: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface PreviewLink {
  id: string
  expiresAt: string
  revokedAt: string | null
  createdAt: string
}

/** What a link is doing, in a word. */
function state(link: PreviewLink, now: number): "revoked" | "expired" | "live" {
  if (link.revokedAt !== null) return "revoked"

  return Date.parse(link.expiresAt) <= now ? "expired" : "live"
}

export function PreviewDialog({ pageId, pageTitle, open, onOpenChange }: PreviewDialogProps) {
  const [links, setLinks] = useState<readonly PreviewLink[] | null>(null)
  const [made, setMade] = useState<{ url: string; expiresAt: string } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    const result = await send<{ links: readonly PreviewLink[] }>(
      `/api/pages/${pageId}/preview-tokens`,
      "GET",
    )

    if (result.ok) setLinks(result.data.links)
    else setFailure(result.message)
  }, [pageId])

  useEffect(() => {
    if (!open) return

    setLinks(null)
    setMade(null)
    setFailure(null)
    setCopied(false)
    void load()
  }, [open, load])

  async function make(): Promise<void> {
    setBusy(true)
    setFailure(null)

    const result = await post<{ link: { url: string; expiresAt: string } }>(
      `/api/pages/${pageId}/preview-tokens`,
      {},
    )

    setBusy(false)

    if (!result.ok) {
      setFailure(result.message)

      return
    }

    /*
     * Held in state rather than refetched, because refetching cannot
     * bring it back: the list knows a link exists and not what it says.
     */
    setMade(result.data.link)
    setCopied(false)
    await load()
  }

  async function stop(link: PreviewLink): Promise<void> {
    setBusy(true)
    setFailure(null)

    const result = await send(`/api/preview-tokens/${link.id}`, "DELETE")

    setBusy(false)

    if (!result.ok) {
      setFailure(result.message)

      return
    }

    await load()
  }

  async function copy(): Promise<void> {
    if (made === null) return

    await navigator.clipboard.writeText(made.url)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1_600)
  }

  const now = Date.now()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Share ${pageTitle}`}
        description="Make a link that shows this page's draft to somebody who cannot sign in."
      >
        <div className="flex flex-col gap-4">
          <div>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void make()}>
              <Link2 aria-hidden="true" className="size-3" />
              New link
            </Button>
          </div>

          {made !== null && (
            <section className="flex flex-col gap-2 rounded-control bg-surface-sunken p-3">
              <p className="text-xs text-foreground-muted">
                {/*
                  Said where somebody will read it, at the moment it is
                  true. The alternative is a merchant closing this and
                  coming back for a copy button that cannot exist.
                */}
                Copy this now — it is not shown again. Expires{" "}
                {new Date(made.expiresAt).toLocaleDateString()}.
              </p>
              <code className="block overflow-x-auto text-xs text-foreground">{made.url}</code>
              <div>
                <Button variant="secondary" size="sm" onClick={() => void copy()}>
                  {copied ? (
                    <Check aria-hidden="true" className="size-3" />
                  ) : (
                    <Copy aria-hidden="true" className="size-3" />
                  )}
                  {copied ? "Copied" : "Copy link"}
                </Button>
              </div>
            </section>
          )}

          {failure !== null && (
            <Alert variant="danger" title="That did not work">
              {failure}
            </Alert>
          )}

          {links === null ? (
            <Spinner label="Loading links" />
          ) : links.length === 0 ? (
            <EmptyState
              title="No links yet"
              description="A link lasts three days, and you can stop one at any time."
            />
          ) : (
            <ul className="flex flex-col gap-1 border-t border-border pt-3">
              {links.map((link) => {
                const status = state(link, now)

                return (
                  <li
                    key={link.id}
                    className="flex items-center justify-between gap-2 rounded-control px-2 py-1 hover:bg-surface-hover"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm text-foreground">
                        Made {new Date(link.createdAt).toLocaleDateString()}
                      </span>
                      <span className="text-xs text-foreground-muted">
                        {status === "live"
                          ? `Works until ${new Date(link.expiresAt).toLocaleDateString()}`
                          : status === "expired"
                            ? "Expired"
                            : "Stopped"}
                      </span>
                    </span>

                    {status === "live" && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        aria-label={`Stop the link made on ${new Date(link.createdAt).toLocaleDateString()}`}
                        onClick={() => void stop(link)}
                      >
                        <Trash2 aria-hidden="true" className="size-3" />
                        Stop
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
