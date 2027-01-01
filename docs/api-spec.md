# Checkout Studio API Specification

**Version:** 1.0

**Status:** API Contract

---

# Overview

Checkout Studio exposes a versioned API for:

- Authentication
- Projects
- Pages
- Revisions
- Assets
- Templates
- Orders
- Stripe
- Publishing
- AI
- Analytics

The API follows REST principles internally while using Next.js Route Handlers and Server Actions.

All responses use a standard response envelope.

---

# Base URL

Development

```
http://localhost:3000/api/v1
```

Production

```
https://app.checkoutstudio.com/api/v1
```

---

# Response Format

Every endpoint returns:

```json
{
  "success": true,
  "data": {},
  "error": null,
  "meta": {}
}
```

Error response

```json
{
  "success": false,
  "data": null,
  "error": {
    "code": "PROJECT_NOT_FOUND",
    "message": "Project not found."
  }
}
```

---

# HTTP Status Codes

200 OK

201 Created

204 No Content

400 Bad Request

401 Unauthorized

403 Forbidden

404 Not Found

409 Conflict

422 Validation Error

429 Too Many Requests

500 Internal Server Error

---

# Authentication

Authentication is ours: a session cookie, resolved against the Session table on
every request. See [security.md](./security.md).

The cookie carries an opaque token and nothing else. Anything a route needs to
know about the caller is read from the database, so a change in role or a
revoked session takes effect on the next request rather than whenever a token
happens to expire.

Every protected request automatically includes:

Authenticated User ID

Organization ID (future)

Session

No API key required for authenticated dashboard requests.

---

# Projects

## Get Projects

GET

```
/projects
```

Returns

All user projects.

---

## Create Project

POST

```
/projects
```

Body

```json
{
  "name": "My Checkout"
}
```

Returns

Project

---

## Get Project

GET

```
/projects/{id}
```

---

## Update Project

PATCH

```
/projects/{id}
```

---

## Delete Project

DELETE

```
/projects/{id}
```

Soft delete only.

---

# Pages

## Get Pages

GET

```
/projects/{projectId}/pages
```

---

## Create Page

POST

```
/projects/{projectId}/pages
```

---

## Duplicate Page

POST

```
/pages/{id}/duplicate
```

---

## Delete Page

DELETE

```
/pages/{id}
```

---

# Drafts

The draft is the mutable working copy of a page. Autosave writes here. See [history-versioning.md](./history-versioning.md).

## Get Draft

GET

```
/pages/{id}/draft
```

Returns

Schema

Draft Version

---

## Save Draft

PATCH

```
/pages/{id}/draft
```

Body

```json
{
  "baseVersion": 14,
  "patch": [
    { "op": "replace", "path": "/nodes/heading_h82k/props/text", "value": "Complete your order" }
  ]
}
```

`patch` is an RFC 6902 JSON Patch against the draft at `baseVersion`. Only changed data is sent, per [performance.md](./performance.md).

The server applies the patch, validates the resulting schema, and rejects any patch that produces an invalid tree.

Returns the new `draftVersion`.

If `baseVersion` is not the current version, returns `409 CONFLICT` with a diff summary. There is no unconditional write path.

Creates no revision.

---

## Resolve Draft Conflict

POST

```
/pages/{id}/draft/resolve
```

Body

```json
{
  "resolution": "mine",
  "document": { "version": "1.0.0", "root": "page_h8", "nodes": {} }
}
```

The one sanctioned way past the version check, and the reason there is no
unconditional write path anywhere else: a conflict is the case where somebody
has seen both sides and chosen, and that choice has to be able to land.

The document arrives whole rather than as a patch, because there is no agreed
base to patch against — that disagreement is what a conflict is.

`document` is sent for either resolution. Keeping theirs still needs it: the
losing side becomes a revision somebody may restore, and the server has never
seen it.

```
resolution: "mine"
      ↓
the current draft is written as a `recovery` revision
      ↓
the posted document becomes the draft, at a new version

resolution: "theirs"
      ↓
the posted document is written as a `recovery` revision
      ↓
the draft is left alone
```

**The snapshot happens first, always.** A snapshot that fails leaves the draft
unchanged and an extra revision, which is harmless; a draft overwritten before
its snapshot exists is somebody's afternoon.

Returns the document the editor should now hold, its `draftVersion`, and the
`recoveryRevisionId` of the side that was put aside.

Rejects a `document` that is not a valid page, either way round: a recovery
snapshot that cannot be opened is not a recovery.

Returns `409 CONFLICT` when a third write lands between the read and the write.
Nothing has been overwritten, and the prompt is asked again against the version
that won.

See **Conflict Resolution** in [history-versioning.md](./history-versioning.md).

---

# Edit Sessions

Prevents two writers on one page before real-time collaboration exists. See **Concurrent Editing** in [history-versioning.md](./history-versioning.md).

## Claim Session

POST

```
/pages/{id}/session
```

Returns the session, or `409` with the current holder's client label and last heartbeat.

---

## Heartbeat

PUT

```
/pages/{id}/session
```

Every 30 seconds. The session expires after 90 seconds without one.

---

## Take Over Session

POST

```
/pages/{id}/session/takeover
```

Notifies the current holder, waits for its pending autosave to flush, then transfers the session.

---

## Release Session

DELETE

```
/pages/{id}/session
```

---

# Revisions

## Save Revision

POST

```
/pages/{id}/revisions
```

Creates an immutable, named snapshot of the current draft.

---

## List Revisions

GET

```
/pages/{id}/revisions
```

---

## Get Revision

GET

```
/revisions/{id}
```

---

## Restore Revision

POST

```
/revisions/{id}/restore
```

Saves the current draft as a `recovery` revision, then copies the selected revision into the draft.

The restored revision is never modified. Nothing is overwritten.

---

# Publish

## Publish Page

POST

```
/pages/{id}/publish
```

Workflow

Validate

↓

Create immutable revision

↓

Update publishedRevisionId

↓

Clear CDN cache

↓

Return published URL

The revision is created from the **draft**, never from a previous revision.

---

## Unpublish Page

POST

```
/pages/{id}/unpublish
```

Clears `publishedRevisionId`. The revision itself is retained.

---

## Create Preview Link

POST

```
/pages/{id}/preview-tokens
```

Returns a signed, expiring URL on `apps/renderer` (`preview/[token]`) that renders the current draft.

---

## Revoke Preview Link

DELETE

```
/preview-tokens/{id}
```

---

# Domains

Custom domains for published checkouts. Verifying or removing a domain also registers or unregisters it as a Stripe payment method domain, per [stripe-integration.md](./stripe-integration.md).

```
GET     /projects/{projectId}/domains
POST    /projects/{projectId}/domains              add a hostname; returns DNS records to create
POST    /domains/{id}/verify                        check DNS, provision SSL
DELETE  /domains/{id}
```

---

# Embeds

```
POST    /pages/{id}/embeds                          register the host hostnames allowed to frame the page
GET     /pages/{id}/embeds
DELETE  /embeds/{id}
```

The registered hostnames populate the `frame-ancestors` policy and are registered as payment method domains.

---

# Submissions

Non-payment form submissions from published pages.

```
POST    /api/checkout/submissions                   public, on apps/renderer, rate limited
GET     /pages/{id}/submissions                     authenticated
```

---

# Coupons

```
GET     /projects/{projectId}/coupons
POST    /projects/{projectId}/coupons
PATCH   /coupons/{id}
DELETE  /coupons/{id}                               deactivates; redemptions are retained
```

See [stripe-integration.md](./stripe-integration.md).

---

# Billing

Our own subscriptions. Fully specified in [pricing-billing.md](./pricing-billing.md).

```
GET     /billing/subscription
GET     /billing/entitlements
GET     /billing/usage
GET     /billing/plans
POST    /billing/checkout-session                   first subscription only
POST    /billing/change-plan
POST    /billing/portal-session
POST    /billing/cancel
POST    /billing/reactivate
POST    /billing/trial
```

Owner only.

---

# Export & Import

Fully specified in [export-import.md](./export-import.md).

```
POST    /export/pages/{pageId}
POST    /export/projects/{projectId}
POST    /export/themes/{themeId}
POST    /export/orders
GET     /export/jobs/{jobId}
POST    /import/analyze
POST    /import/commit
GET     /import/jobs/{jobId}
```

---

# Assets

## Upload Asset

POST

```
/assets
```

Multipart upload.

Supported

Images

Videos

SVG

Fonts

PDF

---

## Get Assets

GET

```
/assets
```

Supports

Pagination

Search

Filtering

Sorting

---

## File Asset

PATCH

```
/projects/{projectId}/assets/{assetId}
```

```json
{ "folder": "Spring sale" }
```

Puts an asset in a folder, or takes it out of one with `null`. A folder is
the name its assets carry — there is no folder to create first, and one stops
existing when the last asset leaves it.

The name is trimmed and its inner runs of whitespace collapsed, and if the
project already has a folder whose name differs only in case, **that spelling
wins**: two folders called "spring sale" and "Spring Sale" is the kind of
thing nobody means to make. The answer carries the folder the asset ended up
in, which is not always the one that was asked for.

**422** for a name that is empty, longer than 60 characters, or contains a
slash — folders do not nest, and a name with a separator in it means
something to whoever typed it that it does not mean here. **404** for an
asset this project does not have.

A body with no `folder` at all is refused rather than read as "unfiled": an
empty object asked for nothing, and moving an asset on the strength of it
would be acting on a request nobody made.

---

## Delete Asset

DELETE

```
/projects/{projectId}/assets/{assetId}
```

Soft delete: the row is dated and the file stays in storage. Whether anything
still uses an asset is answered by reading documents, and that answer can be
wrong in one direction — a row can be put back, and a file removed from
storage cannot.

Refused with **409 `IN_USE`** while any of the project's live pages still
names it, in its draft or in the revision it has published. The refusal lists
the pages, because "in use" leaves somebody opening pages until they find it.
A page whose published version uses it while its draft no longer does is
listed as `Checkout (published)`: the edit is waiting to go live.

Older revisions do not count. An asset deleted today is missing from a
revision restored tomorrow, which the renderer reports as `asset-missing` and
draws around — the alternative is that every asset ever used is in use for
ever.

**404 `ASSET_NOT_FOUND`** for an id this project does not have, which is also
the answer for one already deleted and for another tenant's.

---

# Templates

## List Templates

GET

```
/templates
```

---

## Create Template

POST

```
/templates
```

---

## Install Template

POST

```
/templates/{id}/install
```

---

# Orders

## List Orders

GET

```
/orders
```

Supports

Search

Date range

Status

Pagination

---

## Get Order

GET

```
/orders/{id}
```

---

## Refund Order

POST

```
/orders/{id}/refund
   { amount?: number, reason?: "duplicate" | "fraudulent" | "requested_by_customer" }
```

Uses Stripe. Served at `/api/orders/{id}/refund` — see the note on versioning in [phases.md](./phases.md).

`amount` is minor units and must be a whole positive number; left out, everything still outstanding comes back. More than `total − amountRefunded` is refused on the `amount` field, carrying the figure that is left.

Answers `{ refund: { id, amount, status }, marked }`. `status` is Stripe's own (`pending`, `succeeded`, `failed`, `canceled`), and `amount` is what Stripe is actually sending rather than what was asked for. `marked` is false when `charge.refunded` arrived before the answer did, so the order already says what came back; it is not a failure.

The order's status is **not** set by this response. It is marked `refund_pending`, and the webhook decides `partially_refunded` or `refunded` — see [stripe-integration.md](./stripe-integration.md) § Refunds.

Only the owner of the project the order belongs to may call it. Anyone else gets the same 404 as a caller naming an order that does not exist.

Refused by Stripe → `REFUND_REFUSED`: 422 carrying Stripe's own sentence when Stripe refused the request, 502 when Stripe itself could not be reached.

---

## Notifications

GET

```
/notifications
```

Answers `{ notifications, unread }`. Each notice carries `id`, `kind`, `entityType`, `entityId`, `projectId`, `metadata`, `readAt` and `createdAt` — enough to render a line and link to whatever it is about. `readAt` null is unread.

No project in the path: a notice is addressed to a person, and one about a project is still theirs, so the signed-in account is the whole of the claim.

The list is capped at fifty, newest first. `unread` is counted separately and is not capped, which is the point of sending both — a badge built from the length of a capped list would read fifty for ever once somebody had fifty-one unread.

Read and unread come back together. `readAt` says which is which, and a list of only the unread would drop a notice the moment somebody looked at it.

See [database.md](./database.md) § Notification for what writes them.

---

## Mark Notifications Read

POST

```
/notifications/read
   { ids: string[] }
```

At least one id and at most a hundred. Marking nothing read is a request nobody means to make, and the ceiling matches the list these ids come from — a panel is served fifty and can never have more than fifty to mark, so it keeps an unbounded `IN` out of the database rather than limiting anybody.

By id rather than by "everything up to now". A panel knows exactly which notices it put on the screen, and a cutoff would quietly swallow one that arrived while somebody was reading.

Answers `{ read, unread }`. `read` is how many were unread and now are not; `unread` is what is left, counted after the write, which is what the badge becomes — so a panel needs no second request for the thing this one just changed.

The two can disagree, and that is ordinary: marking four and being told two means two had already been read in another tab. A notice belonging to another account moves nothing and is reported as nothing moved, which is also the answer for an id that does not exist.

Already-read notices are left alone rather than restamped. When one was _first_ read is the only thing that timestamp is for.

---

## Dispute Evidence

GET

```
/orders/{id}/evidence
```

Everything a merchant needs to answer a chargeback, in one answer: the order and what was paid, when the customer paid and from where, each line of what they bought, what they submitted, and the published revision exactly as it was rendered at purchase time — `schema`, `theme`, `symbols`, and the schema and renderer versions that reproduce it. See [stripe-integration.md](./stripe-integration.md) § Disputes.

Nothing is required of the dispute. An order nobody has disputed answers too, because an inquiry can be answered before the webhook that flags the order has landed; `disputeStatus` comes back in the package so the caller can say what state it is in.

Only the owner of the project the order belongs to may call it. Anyone else gets the same 404 as a caller naming an order that does not exist.

Reading it writes an audit entry — `order.dispute.evidence_assembled`, naming who looked, which revision, and nothing the customer wrote. It is the one read in this API that is audited, and the entry cannot withhold the answer: a merchant locked out of their own evidence by an audit write is worse than an entry that is missing.

---

# Stripe

The full payment architecture — Connect onboarding, the pricing engine, webhook verification, and order creation — is defined in [stripe-integration.md](./stripe-integration.md).

Our own subscription billing is a separate integration, defined in [pricing-billing.md](./pricing-billing.md).

## Merchant Endpoints

Authenticated, on `apps/studio`, under `/api/v1`.

```
POST   /stripe/connect/authorize
GET    /stripe/connect/callback
POST   /stripe/connect/disconnect
GET    /stripe/connect/status
```

---

## Customer Endpoints

Public and rate limited, on `apps/renderer`, same-origin with the checkout.

```
POST   /api/checkout/quote
POST   /api/checkout/payment-intent
GET    /api/checkout/status/{sessionId}
```

The payment intent endpoint accepts a signed quote, never an amount, and returns only the client secret.

There is no server-side confirm endpoint. The customer's browser confirms with Stripe.js directly, and the order is created only from the verified webhook. A confirm endpoint would invite trusting the browser's claim of success.

---

## Webhooks

Unversioned, signature-verified, raw body.

```
POST   /api/webhooks/stripe            apps/renderer   Connect (merchant payments)
POST   /api/webhooks/stripe-billing    apps/studio     Billing (our subscriptions)
```

Separate endpoints, separate signing secrets, separate failure domains.

### Retry

```
POST   /api/webhooks/stripe/retry      apps/renderer   Drains the Connect backlog
```

Not Stripe's. Our own scheduler calls this to work through the deliveries that failed the first time, and it is authenticated by `WEBHOOK_RETRY_SECRET` offered as a bearer token — there is no event here, so there is nothing for Stripe to have signed. A wrong or missing secret is a 401 that says nothing about why.

```
Authorization: Bearer <WEBHOOK_RETRY_SECRET>

200  { "processed": 3, "failed": 1, "abandoned": 0 }
401  { "error": "This endpoint is not open." }
500  { "error": "The run could not be completed." }
```

It answers with what the run did rather than acknowledging ahead of it: a scheduler has no deadline to beat, and the summary is the only way anything learns that a run abandoned a delivery. `abandoned` should always be zero — see [stripe-integration.md](./stripe-integration.md) § Retry & Backlog for what a non-zero count means. Calling it twice at once is safe; the second run is handed the deliveries the first did not take.

### Reconciliation

```
POST   /api/reconciliation             apps/renderer   Checks Stripe against our orders
```

Our own scheduler again, behind the same `WEBHOOK_RETRY_SECRET` — both endpoints are one caller reaching one deployment, and a second secret would double what has to be rotated to separate them. Not filed under `webhooks`, because nothing here handles an event and nothing Stripe sends arrives here.

```
Authorization: Bearer <WEBHOOK_RETRY_SECRET>

200  {
       "windowStart": "2026-06-15T11:02:00.000Z",
       "windowEnd": "2026-06-15T12:02:00.000Z",
       "accounts": 25, "skipped": 0,
       "discrepancies": 2, "orphans": 0, "failed": 0
     }
401  { "error": "This endpoint is not open." }
500  { "error": "The sweep could not be completed." }
```

`accounts` is how many were reconciled and `skipped` how many active accounts the run did not reach; `failed` counts the accounts whose own run could not be completed, which is a row in the report rather than a 500 here. A 500 means something further out — the report unwritable, or the account list unreadable.

The numbers to watch are `orphans`, which means a customer paid and we have no record, and a `skipped` that is persistently above zero, which means the installation has outgrown one run an hour. See [stripe-integration.md](./stripe-integration.md) § Reconciliation and [deployment.md](./deployment.md) § Scheduled Work.

---

# AI

## Generate Checkout

POST

```
/ai/generate
```

Body

Prompt

Returns

Schema

---

## Improve Copy

POST

```
/ai/rewrite
```

Returns

Improved content.

---

## Generate FAQ

POST

```
/ai/faq
```

---

## Generate Colors

POST

```
/ai/theme
```

---

# Analytics

## Dashboard

GET

```
/analytics/dashboard
```

Returns

Revenue

Orders

Conversion

Visitors

AOV

---

## Events

POST

```
/analytics/event
```

Used internally.

---

# Search

Global search endpoint

GET

```
/search
```

Supports

Projects

Pages

Templates

Assets

Orders

---

# Validation

All requests use Zod.

Invalid requests return

422

with detailed validation errors.

---

# Pagination

Standard format

```json
{
  "page": 1,
  "pageSize": 25,
  "total": 120,
  "totalPages": 5
}
```

---

# Filtering

Supported

status

createdAt

updatedAt

search

sort

direction

---

# Rate Limiting

Dashboard

100 requests/minute

Public checkout

Per endpoint, per session and per IP, as specified in [stripe-integration.md](./stripe-integration.md)

AI endpoints

Per user and per token budget, as specified in [ai-assistant.md](./ai-assistant.md)

Export and import

As specified in [export-import.md](./export-import.md)

Webhooks

Not rate limited — authenticated by signature

---

# Caching

Assets

CDN cached

Templates

Cached

Published pages

Cached

Authenticated API

Never cached

---

# Error Codes

The complete error code catalog, severity model, and recovery behavior are defined in [error-handling.md](./error-handling.md).

Examples

PROJECT_NOT_FOUND

PAGE_NOT_FOUND

SCHEMA_INVALID

STRIPE_NOT_CONNECTED

PAYMENT_DECLINED

QUOTA_EXCEEDED

VALIDATION_ERROR

UNAUTHORIZED

FORBIDDEN

---

# Security

Every endpoint validates:

Authentication

Authorization

Ownership

Input

Output

Sensitive operations require CSRF protection.

---

# Logging

See [observability.md](./observability.md).

Every write operation logs:

User

Project

Action

Timestamp

IP (where appropriate)

Request ID

---

# API Versioning

Current

```
v1
```

Future versions

```
v2

v3
```

Breaking changes require a new version.

---

# Engineering Principles

The API should be:

Consistent

Predictable

Versioned

Secure

Typed

Documented

Every endpoint should return predictable structures.

Every error should be actionable.

Every request should be validated before execution.
