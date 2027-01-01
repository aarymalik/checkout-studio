# Checkout Studio Database Specification

**Version:** 1.0

**Status:** Core Technical Specification

---

# Overview

Checkout Studio is a multi-tenant SaaS platform.

The database is designed for:

- Unlimited users
- Unlimited projects
- Unlimited checkout pages
- Immutable version history
- Stripe payment integration
- Asset management
- Templates
- Team collaboration (future)
- Plugin support (future)

The database must be scalable, secure, and optimized for production workloads.

---

# Database Technology

ORM:
Prisma

Database:
PostgreSQL

Caching:
Redis (Upstash)

File Storage:
S3-compatible object storage

Authentication:
Ours — see [security.md](./security.md)

Transactional email:
Resend

---

# Entity Relationship Overview

```
User
│
├── Projects
│      │
│      ├── Pages
│      │      │
│      │      ├── Revisions
│      │      ├── Orders
│      │      └── Assets
│      │
│      ├── Themes
│      ├── Templates
│      └── Domains
│
└── Subscription
```

---

# Core Entities

## User

Represents a Checkout Studio account.

Fields:

- id
- email (unique, lowercased on write — two spellings of an address are one account)
- emailVerifiedAt (null until the address is proven)
- passwordHash (Argon2id; see [security.md](./security.md))
- fullName
- avatar
- platformRole (`user` · `staff`)
- createdAt
- updatedAt

`passwordHash` is never selected by a repository method that returns a User to
the rest of the product. It is read by exactly one function, which compares it
and returns a boolean — a hash that never leaves the authentication service
cannot be logged, serialised into a response, or included in an export by
accident.

The user's plan is not stored here. Entitlements are computed from the Subscription on every request, per [pricing-billing.md](./pricing-billing.md).

`platformRole` distinguishes customers from Checkout Studio staff. The Owner · Administrator · Editor · Viewer roles in [security.md](./security.md) are per-organization and live on Membership, which arrives with Organizations in Phase 22. Until then, every project has exactly one user: its owner.

Relationships:

- owns Projects
- has Sessions
- has VerificationTokens
- has Subscription (see [pricing-billing.md](./pricing-billing.md))

---

## Session

A signed-in browser. One row per session, so any one of them can be ended.

Fields:

- id
- userId
- tokenHash (the cookie's value, hashed — a leaked table yields no working cookie)
- expiresAt
- revokedAt (null while live)
- createdAt · lastUsedAt
- userAgent · ipHash (what a person sees on their "active sessions" screen)

Sessions are rows rather than signed claims because a claim is valid until it
expires no matter what is learned about it in between. Signing out, changing a
password and "sign out everywhere" are all the same operation here: set
`revokedAt`.

Lookups are cached in Redis under the token hash, so the common path is not a
database round trip. The cache is dropped on revocation, and a miss falls
through to the table — the table is the truth.

Indexes: `tokenHash` unique · `(userId, revokedAt)` · `expiresAt` for the sweep.

Relationships:

- belongs to User

---

## VerificationToken

A one-time link: confirm an email address, or reset a password.

Fields:

- id
- userId
- tokenHash (hashed, for the same reason as a session)
- purpose (`verify-email` · `reset-password`)
- expiresAt (an hour for a reset, a day for a verification)
- consumedAt (null until used, set in the same transaction as the effect)
- createdAt

Consuming a token and performing its effect happen in one transaction. A reset
that succeeds while the token stays unconsumed is a reset link that works twice.

Issuing a new token for a purpose invalidates the outstanding ones for that
purpose, so a forwarded older email cannot be used after someone asks again.

Relationships:

- belongs to User

---

## UserPreference

How somebody has arranged the product: the panel layout they left, and the
shortcuts they changed.

Fields:

- userId
- key (`shell.layout` · `keyboard.keymap`)
- value (JSONB)
- updatedAt

Keyed by user and name, with no surrogate id: there is nothing else to address a
row by, so writing one is an upsert on the primary key and reading a person's
whole set is one index scan.

One row per setting rather than a column per setting. Both values are opaque to
the database, both change shape as the product does, and neither is ever queried
by its contents — so a migration per preference would be a migration nobody
needs. The trade is that the database cannot validate them, which is why nothing
trusts the stored shape: every reader validates it and falls back to the default,
because a row written by an older version of the product is the ordinary case
rather than corruption.

Relationships:

- belongs to User, and is deleted with it

---

## Project

Represents a business or workspace.

Fields:

- id
- userId
- name
- slug
- description
- logo
- favicon
- defaultThemeId
- publishedPageId
- createdAt
- updatedAt

Relationships:

- belongs to User
- has many Pages
- has many Assets
- has many Templates

---

## Page

Represents one checkout page.

Examples:

- Main Checkout
- Upsell
- Downsell
- Thank You
- Lead Capture

Fields:

- id
- projectId
- title
- slug
- status
- schemaVersion
- draftSchema
- draftVersion
- currentRevisionId
- publishedRevisionId
- createdAt
- updatedAt

`draftSchema` (JSONB) is the mutable working copy. Autosave writes here.

`draftVersion` is a monotonic integer incremented in the same transaction as every draft write. It is the optimistic concurrency token defined in [history-versioning.md](./history-versioning.md).

`currentRevisionId` points to the most recent revision. `publishedRevisionId` points to the revision the public page serves.

Relationships:

- belongs to Project
- has many Revisions
- has many Orders

---

## Revision

Immutable snapshot of a page.

Contains:

- JSON Schema
- Theme snapshot
- Metadata

Fields:

- id
- pageId
- number
- kind
- name
- schema
- theme
- symbols
- schemaVersion
- rendererVersion
- createdBy
- createdAt

`number` is a sequential integer per page (1, 2, 3…).

`kind` records why the revision exists: `manual`, `publish`, `import`, or `recovery`.

`theme` is the fully resolved theme at the moment of creation — the project theme with the page's overrides applied. `symbols` holds the definitions of every symbol the schema instances. Together with `schema`, they make every revision a complete, self-rendering snapshot that later theme or symbol edits cannot change.

Revisions have no mutable fields. Whether a revision is live is derived from `Page.publishedRevisionId`, never stored on the revision.

Publishing never modifies revisions.

Publishing points a Page to a Revision.

---

## Asset

Represents uploaded media.

Supported:

Images

Videos

SVG

Icons

Fonts

PDF

Fields:

- id
- projectId
- fileName (a label, shown in the library — never used to decide where bytes go)
- mimeType (the type the signature matched, never the one a request claimed)
- size
- width
- height
- storageKey
- url
- sha256 (of the stored file)
- renditions (which exist; see below)
- createdAt
- deletedAt

**An asset is identified by its content.** Unique on `(projectId, sha256)`, and
the hash is of the file that was stored rather than the one that arrived — a
sanitized drawing, a re-encoded photograph. So two uploads of the same picture
are one row even when one carried a script and the other carried GPS
coordinates. The storage key is derived from the same hash, so identical bytes
also land on one file.

Recording an asset therefore never fails on a duplicate. It reports that the
row already existed and returns it, because a merchant uploading a logo they
already uploaded has not made a mistake. The first name wins: renaming the row
would rename it everywhere it is already used.

A soft-deleted row matching the same bytes is **restored** rather than left dead
beside a new one. The alternatives are a constraint error on an upload that is
entirely reasonable, or two rows for one file where the visible one is whichever
the query happened to find.

`renditions` is a JSON list of `{size, format, width, height, sizeBytes}`,
validated on read-back against `assetRenditions` in
[@checkout-studio/schema](./schema.md) — nothing in the database checks a JSON
column's shape, so a row written by an older release is something to notice
rather than trust. A row whose list does not parse raises rather than reporting
no renditions, which would show up as a slow page instead of a bug.

Bytes held are summed across every project an account owns, not per project:
`storageBytes` is a plan limit and a plan belongs to a person, so summing per
project would give somebody with five projects five times their allowance.
Renditions are included — a ten-megabyte photograph occupies more than ten
megabytes once it has been written at three widths in two formats — and the sum
is done in SQL, because an account near a twenty-gigabyte ceiling has a great
many rows to add up.

The set is recorded and not inferred, because it depends on the master: a logo
narrower than a thumbnail has none, and an animated one has no AVIF. What is
_not_ recorded is where each file lives — a rendition's key is a function of the
asset's hash and the size and format names, so there is no copy of a path to
drift from where the bytes were written.

---

## Theme

Reusable design tokens.

Contains:

Colors

Typography

Spacing

Radius

Buttons

Inputs

Cards

Effects

Themes are project-level records. Every page references one by `themeId`, per [schema.md](./schema.md), so editing a theme restyles every page in the project.

Published revisions snapshot the resolved theme, so a live page never changes when a theme is edited.

Fields:

- id
- projectId
- name
- version
- tokens (JSONB — the `CheckoutTheme` in [theme-system.md](./theme-system.md))
- extendsThemeId
- createdAt
- updatedAt

---

## Symbol

A reusable subtree shared across pages. See [template-system.md](./template-system.md).

Fields:

- id
- projectId
- name
- version
- rootNodeId
- nodes (JSONB — same node shape as a page schema)
- createdAt
- updatedAt

Pages place symbols with `core.symbol-instance` nodes. Published revisions snapshot the definitions they use.

---

## Template

Reusable checkout.

Contains:

Schema

Theme

Metadata

Preview image

Category

Templates may be:

Private

Public

Marketplace (future)

---

## Order

Represents one successful checkout.

Created only from a verified Stripe webhook, never from a browser assertion. See [stripe-integration.md](./stripe-integration.md).

Fields:

- id
- pageId
- revisionId
- stripeAccountId
- stripePaymentIntentId
- stripeCustomerId
- currency
- subtotal
- discount
- tax
- shipping
- total
- amountRefunded
- status (`paid` · `refund_pending` · `partially_refunded` · `refunded`)
- disputeStatus (`none` · `open` · `won` · `lost`)
- customerId
- checkoutSessionId
- formData (JSONB — submitted non-payment fields)
- ip
- userAgent
- metadata
- createdAt

`amountRefunded` is everything refunded on the payment, as Stripe counts it — a running total, not one refund's amount. It is set from the webhook rather than added to, which is what makes a redelivered event harmless and two refunds arriving backwards end in the right place. `status` is derived from it: nothing back is `paid`, some of it `partially_refunded`, all or more `refunded`.

`refund_pending` is written when our dashboard asks Stripe for a refund, and left by the webhook that confirms it. A refund a merchant makes from Stripe's own dashboard never passes through that state, because it never touches our API.

Writing it is guarded on `amountRefunded`. Stripe often delivers `charge.refunded` before the `refunds.create` response has been read, so the figure the dashboard saw before it asked is compared against the row: unchanged means no webhook has landed and the order is ours to mark; moved means one has, and `refund_pending` would be written over a settled status with no event left to clear it. A `refunded` order is never marked, since nothing is outstanding to be pending.

A refund is read and marked under the owner's scope, joined from the order through its page to the project's user. [stripe-integration.md](./stripe-integration.md) § Refunds asks for "Owner or Administrator on the owning project" and then for the order to belong to that project; a project has exactly one owner in this schema and no roles yet, so both are that one join, and another merchant's order reads as no order at all. The account a refund is asked against comes off the order, not off the project's current connection — it is the account the money was actually taken on, and a merchant who has since reconnected elsewhere still has refunds to make on what they already sold.

`disputeStatus` is written from the webhook as the state the dispute is in, not as the event that arrived. The handler retrieves the dispute from Stripe before writing, so a `charge.dispute.created` redelivered after the dispute closed carries the closed outcome; a write keyed on the event's name would have put `open` over a settled order with no event left to clear it. `none` is one of the outcomes for the same reason: an inquiry opens and closes through these two events as a dispute does, and one that closes with nothing behind it leaves the order undisputed rather than won.

A settled dispute is never moved back to `open` or `none`, and the guard is in the `WHERE` so two deliveries racing lose it in the database. One column cannot hold two disputes, so this costs the case where a second dispute is raised after a first was settled: the row keeps the first one's outcome. That is the better way to be wrong — the merchant is told about the new dispute by the handler rather than by the column, [stripe-integration.md](./stripe-integration.md) § Reconciliation is what corrects the row, and the opposite rule would let one late redelivery flag every settled order on the account.

`revisionId` records exactly which published revision the customer saw. Dispute evidence depends on it, so a revision referenced by an order is never pruned.

`formData` is copied from the checkout session when the order is created, the same way `ip` and `userAgent` are. It is not taken from `Submission`: that table serves form pages, is keyed on `pageId` alone, and has no link to a session, an order or a payment, so nothing in it can be attributed to a purchase — and attributing by page and timestamp is not something that belongs in dispute evidence. A checkout that collects no fields leaves the column SQL null rather than a JSON null, because "nothing was asked" is not "they answered nothing".

`ip`, `userAgent`, and `formData` are dispute evidence. They are part of the financial record and follow its retention, not the 7-day telemetry retention in [observability.md](./observability.md).

`(stripeAccountId, createdAt)` is indexed for [stripe-integration.md](./stripe-integration.md) § Reconciliation, which reads one connected account's orders over a window every hour. The account is the equality and the window the range, so Postgres descends to one merchant and walks only that merchant's orders in time order — which is the order the listing wants, so the sort is free.

Without it the query is not a table scan; the planner uses `createdAt` and filters on the account. That bounds the window but not the platform: each account's run reads every account's orders in the window and throws nearly all of them away, so one hourly run costs the platform's whole hourly volume times the number of connected accounts. The single-column `createdAt` index stays for the question the composite cannot answer — orders across every account over a period — and is the cheaper index for it.

---

## OrderItem

One line of an order, frozen at purchase time.

Fields:

- id
- orderId
- nodeId (the product or bump node in the revision)
- kind (`product` · `bump` · `shipping` · `discount` · `tax`)
- label
- quantity
- unitAmount
- amount

Amounts are integers in minor units.

---

## Customer

A merchant's customer, scoped to one project. Never shared across projects or merchants.

Fields:

- id
- projectId
- email
- name
- phone
- stripeCustomerId (on the connected account)
- createdAt

Unique on (projectId, email).

---

## CheckoutSession

One customer's attempt at one checkout. Issued by the server on the first quote request and returned in its response.

Fields:

- id
- pageId
- revisionId (the revision being served)
- status (`open` · `processing` · `completed` · `abandoned` · `expired`)
- latestQuoteId
- quote (the priced cart the PaymentIntent was created for, frozen at that moment)
- stripePaymentIntentId (unique)
- couponRedemptionId
- ip
- userAgent
- createdAt
- expiresAt (24 hours)

The session is how the server finds the existing PaymentIntent to update when the cart changes, and how `/api/checkout/status/{sessionId}` answers before an order exists.

`quote` is what a webhook arriving days later checks the amount against and builds the order's lines from. It is frozen rather than re-derived: re-pricing at webhook time would quote today's catalogue against yesterday's cart.

### Status

```
         ┌──────────── payment_intent.payment_failed ────────────┐
         ▼                                                       │
       open ──── payment_intent.requires_action ──────────▶ processing
         │                                                       │
         ├──────── payment_intent.canceled ──────────────────────┤
         │                                                       ▼
         │                                                  abandoned
         │
         └──── expiresAt passes, nothing paid ──────────────▶ expired

       open or processing ──── an order is written ──────▶ completed
```

`completed`, `abandoned` and `expired` are final. Nothing a later event says moves a session out of them — Stripe delivers a failed and a succeeded event for one intent when a retry on it goes through, and a paid session that reopened would be quotable again with an order already against it.

`completed` is written inside the order's transaction, never on its own: a session is paid only once there is an order to prove it.

---

## Coupon

Defined by the merchant in Checkout Studio. Stripe coupon objects are **not** used, because they cannot be applied to a PaymentIntent.

Fields:

- id
- projectId
- code (unique per project, case-insensitive)
- type (`percent` · `fixed`)
- value (hundredths: 1999 is a fixed GBP 19.99, 1000 is ten per cent)
- currency (fixed-amount coupons only)
- minimumAmount
- appliesToNodeIds (empty = whole order)
- startsAt
- endsAt
- maxRedemptions
- active
- createdAt

---

## CouponRedemption

Fields:

- id
- couponId
- checkoutSessionId
- orderId
- status (`held` · `redeemed` · `released`)
- heldUntil
- createdAt

A redemption is **held** when the PaymentIntent is created. The limit is checked at that moment, inside a transaction that counts held plus redeemed rows. It becomes **redeemed** from the payment-succeeded webhook, and is **released** on cancellation or when the hold expires after 30 minutes. Holding before payment is what prevents two customers from both taking the last redemption.

---

## StripeConnection

A project's connected Stripe account. Specified in [stripe-integration.md](./stripe-integration.md).

Fields:

- id
- projectId
- stripeAccountId
- chargesEnabled
- payoutsEnabled
- detailsSubmitted
- defaultCurrency
- country
- capabilities
- requirements
- status (`active` · `revoked`)
- connectedAt
- lastSyncedAt

Never stores a secret key.

One Stripe account may back several projects. Disconnecting is project-local; see **Disconnection** in [stripe-integration.md](./stripe-integration.md).

---

## WebhookEvent

Every verified Stripe event, persisted before processing.

Fields:

- id
- stripeEventId (unique)
- source (`connect` · `billing`)
- stripeAccountId
- type
- payload
- status (`received` · `processed` · `failed` · `abandoned`)
- attempts
- lastError
- receivedAt
- processedAt
- nextAttemptAt
- stripePaymentIntentId

Provides permanent deduplication and a durable retry queue.

`nextAttemptAt` is when a failed delivery is due to be tried again, and null when none is — which is true both of a row nobody has failed and of one that has been abandoned. Neither is due, which is exactly what a worker's query asks. It is stored rather than computed from `attempts` and a last-attempted stamp so that "what is due" is one indexed comparison, and so the backoff is decided once where the failure is recorded rather than again in every reader.

The schedule is eight waits — a minute, five, fifteen, an hour, three, six, twelve, twenty-four — so nine attempts in all, spanning about forty-six hours. That sits just inside the three days Stripe keeps retrying, on purpose: overrunning it would leave us trying alone, after the delivery Stripe has given up on, which is the window where nobody is watching. The first two entries are short because a deadlock or a dropped connection is usually over in a minute; the tail is for the failures that were never transient, where retrying every minute for a day only fills the log.

The delay is measured from the failure rather than from the delivery, so a retry that fails an hour later does not come back immediately due.

`abandoned` is a status of its own rather than a failed row with no next attempt. Whoever is reading this table at three in the morning should not have to infer "we have stopped trying" from a null, and a count of them is the alert worth having.

`attempts` counts attempts including the one that succeeded, so a delivery processed first time leaves a 1. Nothing increments on a crash: a process that dies mid-handler leaves the row `received` with its attempts unchanged, which reads as "never processed". What makes a second attempt safe is idempotent order creation, not a counter written before the work.

`stripePaymentIntentId` is the payment a `payment_intent.*` delivery is about, and null for every other type. It exists so [stripe-integration.md](./stripe-integration.md) § Reconciliation can tell a payment we have lost from one whose order is still on its way — the same observation from the listings, distinguished only by whether a delivery is still coming. The intent was otherwise only inside `payload`, where finding it would mean a JSON path scan of a table that grows forever, or an expression index tied to one payload shape.

The route fills it in rather than the repository deriving it: which field holds the intent depends on the event type, and that is Stripe's shape, understood in `packages/api` and two layers above this. A charge or dispute delivery names its intent at `data.object.payment_intent` and is left null, because only `payment_intent.succeeded` writes an order and so no other type can answer the question being asked.

Its index is partial, on `(stripePaymentIntentId, status)` where the column is not null, and lives only in the migration — the schema language cannot express `WHERE`, the same reason `Page_projectId_slug_live_key` is declared there and not in `schema.prisma`. Most of the table has no intent, and indexing those rows would pay for the majority of it to support a lookup that can never match them.

Claiming a due delivery is a single statement: the due rows are selected `FOR UPDATE SKIP LOCKED` and the same statement pushes `nextAttemptAt` five minutes out. The lock is what stops two runs taking the same row; the push is what stops the second run even looking at it while the first is still working, since a row five minutes out is not due. Claiming writes nothing else — not the status, not `attempts` — so `markFailed` stays the single place the schedule advances, and a claimed row is indistinguishable from an unclaimed one except by its due date. That is deliberate: a worker that dies leaves nothing to sweep, because the lease simply expires.

Deliveries are claimed per `source`, because the worker that drains them passes the handler map for one endpoint, and an event dispatched against the wrong map comes back unhandled — leaving the row to be claimed again on every run after it.

A delivery can also reach `abandoned` without running out of schedule, when a claimed row turns out to have no handler at all — a deploy removed one between the failure and the retry. `attempts` is untouched there, as it is by claiming, because it counts handlers that actually ran; `lastError` says that nothing handles the type any more rather than describing an attempt that never happened.

A delivery stops being claimed three days after it arrived. The schedule is shorter than that, so this never cuts a scheduled attempt short; what it bounds is a handler that kills the process rather than throwing, which records no attempt, so `attempts` never rises and the row never reaches `abandoned`. Bounding on age is the only bound available when the counter is the thing not being written.

---

## ReconciliationRun · ReconciliationDiscrepancy

What the hourly job found, per [stripe-integration.md](./stripe-integration.md) § Reconciliation's "discrepancies written to a reconciliation report".

ReconciliationRun fields:

- id
- stripeAccountId
- windowStart
- windowEnd
- outcome (`clean` · `discrepant` · `failed`)
- chargesChecked
- ordersChecked
- lastError
- startedAt
- finishedAt

ReconciliationDiscrepancy fields:

- id
- runId
- kind (`orphan_charge` · `phantom_order` · `amount_mismatch` · `refund_missing` · `refund_overstated`)
- stripeChargeId
- orderId
- stripeAmount
- recordedAmount
- currency
- detectedAt

A run with no discrepancies still gets a row. That is the point of the table rather than an oversight: without it, "nothing diverged" and "the job never ran" are the same observation, and an environment where nothing is checked looks exactly like one where everything is fine — which is the failure the hourly job exists to rule out, so it may not be the failure the report has.

A run is per connected account, not per invocation. The spec reconciles "for each connected account with activity in the window", and the question worth answering a week later is whether _this merchant_ was checked. The invocation is recoverable from the window its rows share.

`failed` is an outcome for the same reason. One account's charges being unreadable is not grounds for recording nothing about it, and a run that threw and left no row would be indistinguishable from an account nobody looked at. A run that found something and _then_ failed is reported as `failed`, keeping both — getting part way and losing the connection is ordinary, and the failure is the more important half to surface.

The row is written once, when the run is over, so `startedAt` and `finishedAt` are both passed and the pair is how long the account took. Opening a row first and closing it later would buy the case where the process is killed mid-account, at the price of an outcome that means nothing yet and open rows that something must interpret. Every failure the process survives is already a `failed` row, and the next window checks the account again.

The outcome is derived from what was found rather than asserted by the caller, because it is a restatement of the other fields and a caller that could disagree with them eventually would.

Both enums are real enums, unlike `Notification.kind`. That column is text because an enum makes every new kind a migration and nothing joins on it; these are the opposite on both counts — the sets are closed by the comparison rather than by what the product grows next, and filtering on them is the whole point, since "any orphan charge pages on-call" is a query.

`refund_overstated` is the one kind the spec does not name, and the migration that added it is what "closed by the comparison" costs. [stripe-integration.md](./stripe-integration.md) § Reconciliation has the reasoning: Stripe's refunded total can fall when a refund fails or is reversed, ours is set from whatever the last delivery said, and the resulting divergence is the opposite of `refund_missing` rather than an instance of it.

`orderId` carries no foreign key, following `Notification` and `AuditLog`. A discrepancy records what was observed at a moment, and an order removed afterwards does not unobserve it — while a cascade would delete the evidence that something was wrong with that very order. `runId` does cascade: a discrepancy without the run that found it is not a record of anything.

Re-running a window is allowed and writes a second run. The report is a record of observations, and two runs observing the same orphan charge made two observations rather than a conflict.

---

## Subscription

Our own billing, on our platform Stripe account. Specified in [pricing-billing.md](./pricing-billing.md), together with UsageRecord and BillingEvent.

---

## Submission

Stores non-payment form submissions.

Examples:

Lead Capture

Newsletter

Waitlist

Contact Form

Fields:

- id
- pageId
- payload
- createdAt

---

## Domain

Represents a custom domain.

Fields:

- id
- projectId
- hostname
- sslStatus
- verified
- primary

Future support:

Multiple domains

---

## Plugin

Reserved for future marketplace.

Fields:

- id
- name
- version
- author
- enabled
- configuration

---

# Relationships

User

↓

Projects

↓

Pages

↓

Revisions

↓

Published Revision

↓

Orders

Assets belong to Projects.

Themes belong to Projects.

Templates belong to Projects.

---

# Revision Strategy

Autosave:

Updates `Page.draftSchema` in place. Creates no revision.

Manual save:

Named revision

Publish:

Revision, then `publishedRevisionId` updated

Restore:

Current draft saved as a `recovery` revision, then the chosen revision copied into the draft

Conflict resolution:

Discarded side saved as a `recovery` revision

Every revision is immutable. Older revisions never change.

---

# Publishing Workflow

Editor

↓

Draft

↓

Validation

↓

Revision created from the draft (kind `publish`)

↓

Publish

↓

Published Revision ID updated

↓

Renderer loads published revision

---

# Autosave

Changes are stored every 5 seconds.

Autosave writes only the draft. It never creates a revision, so frequent saves cost no history storage.

Every draft write carries `baseVersion`; a stale write is rejected with `409 CONFLICT`.

---

# Soft Deletes

Projects

Pages

Templates

Assets

use soft delete.

Fields:

- deletedAt

Orders are never deleted.

## Uniqueness and soft deletion

A unique index does not know about soft deletion, so a deleted row goes on
holding whatever it was unique on. For a page that means its slug — its public
address — and the effect is a URL that can never be used again: delete
`black-friday` and the next one is `black-friday-2`, permanently, with nothing
in the interface explaining why.

So `Page` is unique on `(projectId, slug)` **among live rows only**, through a
partial index created in `20261002180000_live_slug_uniqueness`. Deleting a page
frees its URL. A deleted page serves nothing — the published route filters on
`status` and `deletedAt` both — so holding its address buys nothing and costs
the user a name they cannot reclaim.

Two consequences worth knowing:

- Prisma cannot declare a partial unique index, so the Prisma Client offers no
  `projectId_slug` compound key. Code that wants one page by address queries
  `findFirst` with `deletedAt: null`.
- If page restore is ever built, restoring into a slug something else has taken
  must rename rather than fail. That is what every product with a trash does,
  and a better place for the problem than a URL nobody can reclaim.

---

# Audit Trail

Every important action is logged.

Examples:

Created Project

Published Checkout

Deleted Asset

Changed Theme

Restored Revision

Refunds

Data exports

Billing changes

---

## AuditLog

Append-only. Rows are never updated or deleted, enforced by database permissions rather than application code.

Fields:

- id
- actorId
- actorType (`user` · `staff` · `system`)
- action
- entityType
- entityId
- projectId
- metadata
- ip
- requestId
- createdAt

Retention: 7 years, per [security.md](./security.md).

The write path is built in Phase 2 so every later phase can record audit entries. The viewer arrives with Enterprise features in Phase 22.

---

## Notification

The half of a notice that is not an email. [stripe-integration.md](./stripe-integration.md) § Disputes asks for the merchant to be "notified immediately (email + in-app)", and this is the second half.

Fields:

- id
- userId
- kind
- entityType
- entityId
- projectId
- metadata
- readAt
- createdAt

Deliberately generic. Disputes are the first caller and not the only one in prospect — a plan threshold crossed, a domain verified, a publish that failed — so nothing in the row is about payments. What the row records is what happened and who it is for; the rendering lives wherever the notice is shown, which is also what keeps English out of the database.

`kind` is text rather than an enum, following `AuditLog.action`: an enum would make every new kind a migration, which is a high price for a column nothing joins on. The product layer mirrors it as a union, the way it mirrors `DisputeStatus`, so adding a kind means adding it to the list that tells a renderer what it has to handle.

`projectId` carries no foreign key, also following `AuditLog`. A notice is about what happened, and deleting a project does not unhappen it — the same reason the dispute lookups answer for a deleted project. `userId` does cascade: a notice addressed to an account that no longer exists is not a record of anything.

`entityType` and `entityId` are null when the notice is about nothing in particular, rather than empty strings. A reader deciding whether to render a link asks whether there is an entity, and `""` would answer yes.

`metadata` defaults to an empty object rather than null, because a reader indexes into it and "no facts" is an empty set of them.

`readAt` null is unread, and it is written once: marking a notice read again leaves the first timestamp standing, because when it was _first_ read is the only thing the column is for. Two indexes carry the two questions a panel asks: `(userId, createdAt)` for the list, read backwards for newest-first, and `(userId, readAt)` for the unread count a badge wants on every page.

This is what the single-column trade-off on `Order.disputeStatus` above relies on: one column cannot hold two disputes, so a second dispute raised after a first was settled leaves the row carrying the first one's outcome, and the merchant is told about the new one through a notice rather than by the column.

The dispute handler writes the first of them, `order.disputed`, before it sends the email: a notice needs no address and is a local write, so it is the channel that cannot be refused. An address nobody has proven stops the email and only the email.

---

# Search

Projects

Templates

Assets

Pages

must support full-text search.

---

# Indexing

Create indexes for:

userId

projectId

pageId

slug

status

createdAt

updatedAt

stripePaymentIntentId (unique — the last line of defense against duplicate orders)

stripeEventId (unique)

stripeAccountId

checkoutSessionId

(projectId, code) on Coupon — unique, case-insensitive

(projectId, email) on Customer — unique

hostname

---

# Security

Users may access only their own projects.

Every query must validate ownership.

Never expose:

Stripe Secret Keys

Passwords

Private Tokens

API Secrets

---

# Multi-Tenancy

Every entity belongs to a tenant.

Tenant isolation must exist at every query.

Future support:

Organizations

Teams

Roles

Permissions

without database redesign.

---

# Transactions

Use database transactions for:

Publishing

Order creation

Asset deletion

Revision restoration

Theme duplication

Project duplication

---

# Backups

Migration discipline and the expand/contract rule are defined in [release-process.md](./release-process.md).

Database backups:

Daily

Point-in-time recovery enabled.

---

# Performance

Large JSON schemas should remain in JSONB columns.

Frequently queried fields remain relational.

Avoid unnecessary joins.

Use pagination for large datasets.

---

# Future Expansion

The schema must support:

AI-generated pages

Collaboration

Comments

Shared projects

Marketplace templates

Marketplace plugins

Localization

A/B testing

Analytics

Version comparison

without breaking existing data.

---

# Engineering Principles

The database stores data.

The schema stores structure.

The renderer displays pages.

The editor edits pages.

The server coordinates everything.

Each layer has one responsibility.
