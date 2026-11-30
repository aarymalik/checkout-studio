import "server-only"

import { resolveTxt } from "node:dns/promises"

import { domainRepository, type TenantContext } from "@checkout-studio/database"
import type { StoredDomain } from "@checkout-studio/database"
import { parseEmbedOrigin } from "@checkout-studio/utils"

import { assertCan } from "../billing/entitlements"
import { generateToken } from "../auth/tokens"

/**
 * The hostnames a project serves its checkouts from.
 *
 * docs/api-spec.md § Domains. Adding one records an intention; until the
 * DNS agrees it serves nothing, because `publishedRepository` asks for a
 * verified domain and an unverified one is a row rather than a route.
 *
 * ## Ownership is proved with a TXT record
 *
 * Not a CNAME. An apex domain cannot carry one, and where traffic goes is
 * a different question from who owns the name — a merchant may want the
 * second answered before they point the first at us.
 *
 * The token is checked on every verification rather than once, so a
 * record removed later stops verifying. A domain that was verified stays
 * verified until somebody re-checks it, which is the honest behaviour:
 * we know what the DNS said when we asked, not what it says now.
 *
 * ## The lookup is a seam
 *
 * `resolve` is injectable for the same reason the import pipeline's fetch
 * is: a test that asked the real DNS would be a test of somebody else's
 * nameserver, and would fail on a train.
 *
 * ## Certificates are not issued here
 *
 * `sslStatus` moves to `pending` when a domain verifies and no further.
 * Issuing is the platform's — on Vercel it is their API — and inventing
 * a provisioning call that cannot be run would be worse than an honest
 * `pending` that says what is being waited on.
 */

/** Where the record goes, under the hostname being verified. */
const RECORD_PREFIX = "_checkout-studio"

/** How a TXT value is recognised as ours rather than somebody else's. */
const VALUE_PREFIX = "checkout-studio-verification="

export interface DnsRecord {
  type: "TXT"
  name: string
  value: string
}

export type DomainAddition =
  | { ok: true; domain: StoredDomain; record: DnsRecord }
  /** Not a hostname we can serve. `message` is addressed to the merchant. */
  | { ok: false; reason: "invalid"; message: string }
  /** Somebody already has it — possibly this project. */
  | { ok: false; reason: "taken" }

export type DomainVerification =
  | { ok: true; verified: true }
  /** The record is not there yet, which is the ordinary case. */
  | { ok: true; verified: false }
  | { ok: false; reason: "not-found" }

/** Looks up TXT records. Injected in tests; the real one asks DNS. */
export type TxtResolver = (name: string) => Promise<readonly (readonly string[])[]>

/** What a merchant has to create, for a hostname and its token. */
export function recordFor(domain: Pick<StoredDomain, "hostname" | "verificationToken">): DnsRecord {
  return {
    type: "TXT",
    name: `${RECORD_PREFIX}.${domain.hostname}`,
    value: `${VALUE_PREFIX}${domain.verificationToken}`,
  }
}

export async function addDomain(tenant: TenantContext, hostname: string): Promise<DomainAddition> {
  /*
   * Through the embed allowlist's parser, which already decides what a
   * hostname we can serve looks like — https, no wildcards, no path. A
   * second opinion here would be a second set of rules about the same
   * question, and the two would disagree about something eventually.
   */
  const parsed = parseEmbedOrigin(hostname, "live")

  if (!parsed.ok) return { ok: false, reason: "invalid", message: parsed.message }

  await assertCan(tenant.userId, "addCustomDomain", {
    current: await domainRepository.countFor(tenant),
  })

  const added = await domainRepository.add(tenant, {
    hostname: new URL(parsed.origin).hostname,
    verificationToken: generateToken(),
  })

  // Null means the unique constraint refused it, which is the database
  // deciding rather than a read that could have been stale.
  if (added === null) return { ok: false, reason: "taken" }

  return { ok: true, domain: added, record: recordFor(added) }
}

export async function listDomains(tenant: TenantContext): Promise<readonly StoredDomain[]> {
  return domainRepository.list(tenant)
}

/**
 * Asks the DNS whether the record is there, and records what it said.
 *
 * A failed lookup and a missing record are the same answer. A merchant
 * who has not created it yet and one whose nameserver is slow both need
 * to be told the same thing: not yet, try again.
 */
export async function verifyDomain(
  tenant: TenantContext,
  id: string,
  resolve: TxtResolver = resolveTxt,
): Promise<DomainVerification> {
  const domain = await domainRepository.findById(tenant, id)

  if (domain === null) return { ok: false, reason: "not-found" }

  const record = recordFor(domain)
  // Declared without a value: every path either assigns it or returns,
  // so an initialiser here would be a value nothing reads.
  let values: readonly (readonly string[])[]

  try {
    values = await resolve(record.name)
  } catch {
    return { ok: true, verified: false }
  }

  /*
   * A TXT record arrives as chunks that a resolver may have split, so
   * each answer is joined before it is compared. A value split across two
   * strings is the same value.
   */
  const present = values.some((chunks) => chunks.join("") === record.value)

  if (!present) return { ok: true, verified: false }

  await domainRepository.markVerified(tenant, id)
  /*
   * Pending, not issued. The DNS is right and a certificate is somebody
   * else's to produce; saying `issued` here would be claiming something
   * nobody checked.
   */
  await domainRepository.setSslStatus(tenant, id, "pending")

  return { ok: true, verified: true }
}

/** Takes a hostname off a project. False when there was nothing to take. */
export async function removeDomain(tenant: TenantContext, id: string): Promise<boolean> {
  return domainRepository.remove(tenant, id)
}
