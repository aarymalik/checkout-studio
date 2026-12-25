import "server-only"

import { auditRepository, orderRepository, type TenantContext } from "@checkout-studio/database"
import type { DisputeEvidence } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

/**
 * Everything a merchant needs to answer a chargeback.
 *
 * docs/stripe-integration.md § Disputes: the package is "assembled
 * automatically" — the published revision as rendered at purchase time, what
 * the customer submitted, the timestamps, and the terms they were shown. All
 * of it is already written down, so this gathers rather than builds.
 *
 * ```
 * find it            scoped to its owner, in the repository's own join
 * write the audit    who pulled the package, and when
 * answer             exactly what was found
 * ```
 *
 * ## Nothing is required of the dispute
 *
 * The order does not have to be disputed. `findDisputeEvidence` explains why
 * the repository does not filter on it — assembling on `charge.dispute.created`
 * would race the write that flags the order — and a merchant-facing read has
 * its own reason: an inquiry can be answered before the row ever says `open`,
 * and refusing a merchant their own order's record because a webhook has not
 * landed yet would be a refusal they can do nothing about. `disputeStatus`
 * comes back in the package, so whoever is reading can say what state it is in.
 *
 * ## Why a read is audited at all
 *
 * docs/security.md tracks operations rather than reads, and this is the
 * exception its "Audit Sensitive Operations" line is for. One response
 * carries a customer's address, what they typed, their IP and their user
 * agent — the widest view of one person this product ever hands out. A
 * dispute is also a proceeding with a deadline, so a merchant has their own
 * use for a dated record of when they pulled the evidence.
 *
 * The entry is not allowed to withhold the package. A refund audits before
 * answering because money has already moved and the entry is what somebody
 * reconciles from; here nothing has moved, the deadline is the point, and a
 * merchant locked out of their own evidence by an audit write is the worse
 * failure. So it is logged and the package is served.
 */

export type EvidenceOutcome =
  | { ok: true; evidence: DisputeEvidence }
  /** No such order, or not one this caller owns. The two are one answer. */
  | { ok: false; reason: "not-found" }

export async function assembleDisputeEvidence(
  tenant: TenantContext,
  orderId: string,
): Promise<EvidenceOutcome> {
  const evidence = await orderRepository.findDisputeEvidence(tenant, orderId)

  if (evidence === null) return { ok: false, reason: "not-found" }

  await recordEvidenceAudit(tenant, evidence)

  return { ok: true, evidence }
}

async function recordEvidenceAudit(
  tenant: TenantContext,
  evidence: DisputeEvidence,
): Promise<void> {
  try {
    await auditRepository.record(tenant, {
      action: "order.dispute.evidence_assembled",
      entityType: "Order",
      entityId: evidence.orderId,
      projectId: evidence.projectId,
      /*
       * Counts and ids, and nothing a customer wrote. The log is kept for
       * seven years per docs/security.md, which is longer than the record
       * the address came from — copying it here would quietly extend its
       * retention, and the order is where to look anyway.
       */
      metadata: {
        revisionId: evidence.revision.id,
        revisionNumber: evidence.revision.number,
        disputeStatus: evidence.disputeStatus,
        items: evidence.items.length,
      },
    })
  } catch (error) {
    logger.error("order.dispute.evidence_audit_failed", {
      orderId: evidence.orderId,
      projectId: evidence.projectId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
