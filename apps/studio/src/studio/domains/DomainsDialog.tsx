"use client"

import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Input,
  Spinner,
} from "@checkout-studio/ui"
import { Check, Copy, Plus, RefreshCw, Trash2 } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import type { FormEvent, ReactNode } from "react"

import { post, send } from "@/lib/api-client"

/**
 * Serving a checkout from the merchant's own domain.
 *
 * docs/api-spec.md § Domains. The endpoints have existed since the routes
 * landed and the only way to reach them was curl.
 *
 * ## The record is the whole screen
 *
 * Adding a hostname does nothing by itself: it records an intention, and
 * until a TXT record exists under that name we will not serve it. So the
 * record a merchant has to create is not a detail behind a disclosure — it
 * is the one thing this dialog is for, shown in full for every domain that
 * is still waiting, with each half copyable on its own because a DNS panel
 * has two boxes to paste into.
 *
 * It comes from the server rather than being assembled here. What makes a
 * value ours is a pair of prefixes, and a second copy of them in the
 * browser would eventually disagree with the one doing the checking.
 *
 * ## Not verified yet is not an error
 *
 * Pressing Check before the record has spread is the ordinary first
 * attempt, so it answers with a sentence under the domain rather than a
 * red banner. A merchant who is told something failed will go looking for
 * what they did wrong, and they did nothing wrong.
 */

export interface DomainsDialogProps {
  projectId: string
  projectName: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface DnsRecord {
  type: string
  name: string
  value: string
}

interface Domain {
  id: string
  hostname: string
  verified: boolean
  sslStatus: "pending" | "issued" | "failed"
  record: DnsRecord
}

/** What a verified domain's certificate is doing, in a sentence. */
const CERTIFICATES: Readonly<Record<Domain["sslStatus"], string>> = {
  pending: "Certificate being issued. This usually takes a few minutes.",
  issued: "Serving over HTTPS.",
  /*
   * Checking again is a real remedy rather than a shrug: verifying a
   * domain puts its certificate back to pending, so the attempt is made
   * again from the same button.
   */
  failed: "The certificate could not be issued. Check the record again to try once more.",
}

export function DomainsDialog({ projectId, projectName, open, onOpenChange }: DomainsDialogProps) {
  const [domains, setDomains] = useState<readonly Domain[] | null>(null)
  const [typed, setTyped] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Which half of which record was copied, so one tick shows at a time. */
  const [copied, setCopied] = useState<string | null>(null)
  /** The domain whose last check found nothing. Not a failure. */
  const [waiting, setWaiting] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    const result = await send<{ domains: readonly Domain[] }>(
      `/api/projects/${projectId}/domains`,
      "GET",
    )

    if (result.ok) setDomains(result.data.domains)
    else setFailure(result.message)
  }, [projectId])

  useEffect(() => {
    if (!open) return

    // Cleared on every opening. A list belonging to the project this was
    // opened for before reads as this project's, and is not.
    setDomains(null)
    setTyped("")
    setProblem(null)
    setFailure(null)
    setWaiting(null)
    void load()
  }, [open, load])

  async function add(event: FormEvent): Promise<void> {
    event.preventDefault()

    if (typed.trim() === "") return

    setBusy(true)
    setProblem(null)

    const result = await post(`/api/projects/${projectId}/domains`, { hostname: typed })

    setBusy(false)

    if (!result.ok) {
      /*
       * `fields.hostname` first: the route puts both of its refusals on
       * that field so the sentence can land under the box, and the
       * envelope's own message is the generic one about highlighted
       * fields. A plan limit has no field, so it falls through to its own
       * message — which is the one carrying what to do about it.
       */
      setProblem(result.fields["hostname"] ?? result.message)

      return
    }

    setTyped("")
    /*
     * Reloaded rather than appended from the answer. The row that came
     * back is the same row the list will hold, and one way of getting the
     * list is one thing that can be wrong.
     */
    await load()
  }

  async function check(domain: Domain): Promise<void> {
    setBusy(true)
    setFailure(null)
    setWaiting(null)

    // `post` and not `send`, which has no POST: the route takes no body, so
    // an empty object is what carries the method.
    const result = await post<{ verified: boolean }>(`/api/domains/${domain.id}/verify`, {})

    setBusy(false)

    if (!result.ok) {
      setFailure(result.message)

      return
    }

    if (!result.data.verified) {
      setWaiting(domain.id)

      return
    }

    await load()
  }

  async function remove(domain: Domain): Promise<void> {
    setBusy(true)
    setFailure(null)

    const result = await send(`/api/domains/${domain.id}`, "DELETE")

    setBusy(false)

    if (!result.ok) {
      setFailure(result.message)

      return
    }

    await load()
  }

  async function copy(key: string, text: string): Promise<void> {
    await navigator.clipboard.writeText(text)
    setCopied(key)
    window.setTimeout(() => setCopied(null), 1_600)
  }

  function half(domain: Domain, label: string, field: "name" | "value"): ReactNode {
    const key = `${domain.id}:${field}`

    return (
      <div className="flex items-center gap-2">
        <span className="w-10 shrink-0 text-xs text-foreground-muted">{label}</span>
        <code className="min-w-0 flex-1 truncate rounded-control bg-surface-sunken px-2 py-1 text-xs text-foreground">
          {domain.record[field]}
        </code>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Copy the record ${label.toLowerCase()} for ${domain.hostname}`}
          onClick={() => void copy(key, domain.record[field])}
        >
          {copied === key ? (
            <Check aria-hidden="true" className="size-3" />
          ) : (
            <Copy aria-hidden="true" className="size-3" />
          )}
        </Button>
      </div>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Domains for ${projectName}`}
        description="Serve this project's checkouts from your own domain. Add one, create the record it gives you, then check it."
      >
        <div className="flex flex-col gap-4">
          <form onSubmit={(event) => void add(event)} className="flex items-end gap-2">
            <Input
              label="Add a domain"
              placeholder="pay.example.com"
              value={typed}
              {...(problem === null ? {} : { error: problem })}
              onChange={(event) => setTyped(event.target.value)}
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="secondary" size="sm" disabled={busy}>
              <Plus aria-hidden="true" className="size-3" />
              Add
            </Button>
          </form>

          {failure !== null && (
            <Alert variant="danger" title="Something went wrong">
              {failure}
            </Alert>
          )}

          {domains === null ? (
            <Spinner label="Loading domains" />
          ) : domains.length === 0 ? (
            <EmptyState
              title="No domains yet"
              description="Checkouts are served from our domain until you add one of yours."
            />
          ) : (
            <ul className="flex flex-col gap-3 border-t border-border pt-4">
              {domains.map((domain) => (
                <li key={domain.id} className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm text-foreground">{domain.hostname}</span>
                      <span className="text-xs text-foreground-muted">
                        {domain.verified
                          ? CERTIFICATES[domain.sslStatus]
                          : "Waiting for the record below."}
                      </span>
                    </span>

                    <span className="flex shrink-0 items-center gap-1">
                      {/*
                        Offered for a verified domain too. A record removed
                        later stops verifying, and somebody who has just
                        changed their DNS needs a way to ask again.
                      */}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        aria-label={`Check the record for ${domain.hostname}`}
                        onClick={() => void check(domain)}
                      >
                        <RefreshCw aria-hidden="true" className="size-3" />
                        Check
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        aria-label={`Remove ${domain.hostname}`}
                        onClick={() => void remove(domain)}
                      >
                        <Trash2 aria-hidden="true" className="size-3" />
                      </Button>
                    </span>
                  </div>

                  {!domain.verified && (
                    <div className="flex flex-col gap-1 pl-2">
                      <span className="text-xs text-foreground-muted">
                        Create this {domain.record.type} record with your DNS provider:
                      </span>
                      {half(domain, "Name", "name")}
                      {half(domain, "Value", "value")}
                    </div>
                  )}

                  {waiting === domain.id && (
                    <p role="status" className="pl-2 text-xs text-foreground-muted">
                      The record is not visible yet. DNS changes can take a few minutes to spread —
                      check again shortly.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
