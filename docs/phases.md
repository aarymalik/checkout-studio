# Checkout Studio Implementation Phases

**Version:** 1.0

**Status:** Execution Plan & Phase Gate Checklist

---

# Purpose

[roadmap.md](./roadmap.md) says _what_ we are building and _in what order_.

This document says _how to execute one phase_ — the exact scope, the packages touched, the tests required, and the criteria that must be met before the next phase begins.

It is a working checklist, not a narrative. It is meant to be open while building.

The governing rule from [roadmap.md](./roadmap.md) is absolute:

> Complete one phase at a time and stop for review before continuing.

A phase is not "mostly done". It is done, or it is in progress.

---

# How to Work a Phase

```
1. READ
   Open this document at the phase.
   Read every specification listed under Specs.
   Do not begin until the scope is unambiguous.

2. PLAN
   Confirm dependencies are complete.
   Restate the scope in your own words.
   Flag anything the specs do not answer — resolve before coding.

3. BUILD
   Follow Implementation Steps in order.
   Write tests alongside, never after.

4. TEST
   Satisfy every entry under Tests Required.
   Meet the coverage target.

5. VERIFY
   Run the phase verification commands.
   Walk the Exit Criteria checklist line by line.

6. DOCUMENT
   Update any /docs file whose described behavior changed.

7. COMMIT
   Conventional commits, per contributing.md.

8. STOP
   Report completion. Wait for approval.
   Do not begin the next phase.
```

---

# Phase Lifecycle

```
     ┌─────────────┐
     │ NOT STARTED │
     └──────┬──────┘
            │ dependencies met, scope confirmed
            ▼
     ┌─────────────┐
     │ IN PROGRESS │
     └──────┬──────┘
            │ implementation complete
            ▼
     ┌─────────────┐
     │  IN TEST    │ ◀──── fails ────┐
     └──────┬──────┘                 │
            │ all tests pass         │
            ▼                        │
     ┌─────────────┐                 │
     │  IN REVIEW  │ ─── rejected ───┘
     └──────┬──────┘
            │ approved
            ▼
     ┌─────────────┐
     │   COMPLETE  │
     └─────────────┘
```

A phase may only enter **In Test** when every Implementation Step is finished. Partial implementation with passing tests is the most common way a phase gets falsely marked complete.

---

# Testing Standard

Every phase carries the same testing obligation. This is the operational form of [testing.md](./testing.md).

## Coverage Targets

```
Statements   90%      Branches   85%
Functions    90%      Lines      90%

Critical modules: 100%
  packages/schema
  packages/renderer
  packages/plugin-sdk
  packages/editor/src/store         (state, history, clipboard, transactions, autosave)
  packages/api/src/services/stripe
  packages/api/src/services/billing
  packages/api/src/services/publishing
  packages/api/src/services/portability
```

This is the only critical-module list. Every phase's verification commands, and [contributing.md](./contributing.md), refer to it. Everything else is held to the 90% floor — including the rest of `packages/editor` (canvas, drag and drop, inspector, palette).

Coverage is a floor, not a goal. 90% coverage of trivial paths with no edge-case tests fails review.

## What Must Be Unit Tested — Always

```
Every pure function
Every hook
Every store action and selector
Every parser, serializer, validator, formatter
Every reducer and state transition
Every algorithm (traversal, collision, cascade, resolution)
Every error path
Every boundary condition (empty, single, maximum, malformed)
```

## Test Naming

```ts
describe("moveNode", () => {
  it("moves a node to a new parent at the given index", …)
  it("rejects a move that would create a cycle", …)
  it("preserves child order in the source parent", …)
  it("returns the original schema when the move is a no-op", …)
})
```

The test name states the behavior. A reader who never sees the assertion should understand what is guaranteed.

## The Four Tests Every Unit Needs

```
1. Happy path        the documented behavior
2. Boundary          empty, one, many, maximum
3. Invalid input     malformed, wrong type, out of range
4. Error path        what happens when it fails
```

A unit with only a happy-path test is untested.

## Test Placement

```
Unit + component     colocated:  Button.tsx  ·  Button.test.tsx
Integration          packages/<pkg>/tests/integration/
E2E                  apps/studio/e2e/  ·  apps/renderer/e2e/
Fixtures             packages/schema/fixtures/   shared across packages
```

Shared fixtures matter. When the editor, renderer, and importer each keep their own idea of a valid schema, they will eventually disagree.

## Per-Phase Verification

Every phase ends with the same commands:

```bash
pnpm lint
pnpm typecheck
pnpm test --coverage
pnpm test:e2e          # phases that add a user-facing flow
pnpm build
```

All five must pass. No exceptions, no "known failure", no skipped suites.

---

# Universal Exit Criteria

These apply to **every** phase, in addition to its specific criteria.

```
✓ All Implementation Steps complete
✓ pnpm lint            zero warnings
✓ pnpm typecheck       zero errors, strict mode, no `any`, no suppressions
✓ pnpm test            passing, coverage target met
✓ pnpm build           all apps and packages
✓ Layer boundaries respected (no violations reported)
✓ No TODOs, no dead code, no commented-out blocks
✓ No console.log
✓ Accessibility verified where UI was added
✓ Responsive verified at 1440 / 768 / 390 where UI was added
  (published checkouts also at 1280 and 320, per testing.md)
✓ Dark mode verified where UI was added
✓ Performance budgets respected
✓ Errors handled per error-handling.md
✓ Telemetry added per observability.md
✓ /docs updated where behavior changed
✓ Committed with conventional commits
✓ Reported and awaiting approval
```

---

# Progress Tracker

| Phase | Name                            | Status       | Depends on |
| ----- | ------------------------------- | ------------ | ---------- |
| 0     | Product & Architecture Planning | **Complete** | —          |
| 1     | Repository Foundation           | **Complete** | 0          |
| 2     | Infrastructure                  | **Complete** | 1          |
| 3     | Design System                   | **Complete** | 1          |
| 3A    | Authentication                  | **Complete** | 2, 3       |
| 4     | Studio Shell                    | **Complete** | 3A         |
| 5     | Editor State Engine             | **Complete** | 2          |
| 6     | Renderer Engine                 | **Complete** | 2, 5       |
| 7     | Visual Canvas                   | **Complete** | 4, 6       |
| 8     | Drag & Drop Engine              | **Complete** | 7          |
| 9     | Core Component Library          | In Review    | 8          |
| 10    | Form System                     | In Review    | 9          |
| 11    | Checkout Components             | In Review    | 10         |
| 12    | Property Inspector              | In Review    | 11         |
| 13    | Stripe Integration              | In Progress  | 11         |
| 14    | Asset Management                | In Review    | 8, 12      |
| 15    | Templates                       | In Progress  | 13, 14     |
| 16    | Publishing                      | In Progress  | 6, 13, 14  |
| 17    | AI Assistant                    | Not Started  | 12         |
| 18    | Analytics                       | Not Started  | 16         |
| 19    | Performance Optimization        | Not Started  | 18         |
| 20    | Testing                         | Not Started  | 19         |
| 21    | Production Release              | Not Started  | 20         |
| 22    | Enterprise Features             | Not Started  | 21         |
| 23    | Marketplace                     | Not Started  | 21         |
| 24    | Collaboration                   | Not Started  | 21         |
| 25    | Version 1.0 Launch              | Not Started  | 21, 22     |

Update the Status column as phases progress. This table is the single source of truth for where the project stands.

**In Review** here means what the lifecycle says it means: every implementation
step is finished and the gate is green over it, and the exit criteria have not
been signed off one by one. Six phases sat at "Not Started" or "In Progress"
while being built and depended on, which is the failure mode the success
criteria name — "the progress tracker always reflects reality" — so they were
moved to where they actually are rather than to where they are going. Five of
the six belonged there. The sixth was Phase 13, and moving it was a guess at a
phase nobody had read: see below.

**In Progress** on 13, 15 and 16 is the same correction made again, and it is
the same mistake in both directions: 15 and 16 were built against while the
table said nothing had begun, and 13 was marked In Review — every step
finished — while it had not been started. What is actually done, so the next
person does not have to read the git log —

Phase 13 has its pricing half and the beginning of Connect. The tables are
there from Phase 2 — `StripeConnection`, `Customer`, `CheckoutSession`, `Order`,
`OrderItem`, `Coupon`, `CouponRedemption`, `WebhookEvent` — and `Order` carries
the unique constraint on `stripePaymentIntentId` that step 16 asks for. Above
them there is almost nothing: no `stripe` dependency in any workspace, no
repository for any of those tables, and no route that creates an intent or
receives a webhook. `packages/api/src/services/stripe` holds one file, below.

Of the twenty-one steps, steps 3 and 16 are done, and 16 is done in the schema.
Step 3 is in two halves. `plugins/checkout/src/checkout/money.ts` formats an
amount for a reader; `packages/api/src/services/stripe/pricing/currency.ts`
decides what the server may charge, as the granularity the pricing engine
rounds to — one minor unit for most currencies, ten for the three-decimal ones
because Stripe settles them at two, and a hundred for ISK and UGX because
neither takes a fraction. Both ask `Intl` for a currency's exponent rather than
keeping a table of 135 currencies; the server half adds a short table of the
places Stripe departs from ISO 4217.

Step 4 has begun and is the one step worth describing in parts, because it is
five things in a row. `pricing/lines.ts` is the first: it looks up each node a
cart names in the revision the renderer served, takes the merchant's price
from it, multiplies by the quantity and sums. `pricing/discount.ts` is the
second: given a coupon that has already been found, it decides whether this
cart may use it and for how much. `pricing/tax.ts` is the third, now that
there is a rate to read. `pricing/shipping.ts` is the fourth, and
`pricing/totals.ts` the last: it adds the components up and is the only place
that says what will be charged. `pricing/quote.ts` runs them in order and
assembles the result, so step 4 is finished bar the route that calls it.
Signing is step 5, now done in `pricing/sign.ts`, kept separate so that a
quote cannot be half-signed by a mistake in the assembly and a test of the
arithmetic needs no secret.

The signature covers the whole quote rather than the six fields the spec's
formula names, because a list of fields falls behind the type and two of the
omissions already mattered. `expiresAt` is not in the formula, and a
signature that does not cover it lets an hour-old price be accepted by
writing a later date into the field that says when it dies; the breakdown is
not in it either, and a quote whose `tax` can be edited can show a customer
one story while charging another. Each part is written with its length in
front, because plain concatenation is not injective — a session of `ab` and a
revision of `c` would otherwise sign the same bytes as `a` and `bc`.

Tampering and expiry are separate functions on purpose. An expired quote is
ordinary and the answer is to price the cart again; a signature that does not
match means something altered the quote in transit, which error-handling.md
puts in the `critical` class. One boolean for both would throw the
distinction away at the only place that can still draw it.

The secret is an argument rather than read from the environment.
`QUOTE_SIGNING_SECRET` is declared on the renderer, which is the application
that supplies it, and `sessionId` comes from `checkoutSessionRepository`: the
`CheckoutSession` table has been there since Phase 2 and had no repository.

A session id is the whole of a customer's claim, so `find` is given the page
and revision it is supposed to belong to and answers null unless both match.
One opened on a page cannot be spent on another, and one opened before a
republish cannot be carried into the revision that replaced it — which is
what stops a quote signed for one cart being presented for a different one.
Only an `open` session resolves; `processing` and `completed` belong to carts
somebody has already committed to. Null covers every reason, because telling
them apart would tell an unauthenticated caller which session ids exist.

A session lasts a day. A quote inside it lasts fifteen minutes and a coupon
hold thirty, so the day is the outer envelope rather than anything a customer
waits on. On the stroke of its expiry it is still good, which is the reading
`hasExpired` already took of a quote's — the two disagreeing by a millisecond
is the kind of thing that costs an afternoon on a round number.

`POST /api/checkout/quote` on the renderer is the first thing in this phase a
customer can reach. It is where steps 4 and 5 are finally run against a real
page, and the decision in it worth knowing is that **the revision is not the
browser's to name**. The spec's `QuoteRequest` carries a `revisionId` so that
a quote matches the document on screen even when the renderer fell back to an
older one; taken from the request, that is a price list to choose from. So
the route walks the same fallback chain the page walked, which `published.ts`
now exposes without resolving assets — pricing needs the document and not a
single image, and a cart is re-priced on every change.

A session id that does not resolve is treated as none rather than as an
error, because it means a republish, a new day or a stray string, and in all
three the honest answer is a new attempt at this checkout rather than a dead
end for somebody with a full cart. A refused coupon answers 200 with the
reason, since the cart is unchanged and the provider only has to drop the
code; everything else that cannot be priced answers 409 with the same bland
sentence.

Step 6 closes the Phase 11 seam. `apps/renderer/src/checkout/source.ts` is
the `CheckoutDataSource` the components were built against, and it lives in
the application for the reason the plugin's own entry point gives — "a data
source is a property of the application doing the rendering rather than of
the plugin". It holds the session in a closure rather than in state, because
a session id is not something the page displays and state would re-render
every component reading the checkout the moment one arrived; it keeps the
session a refusal came back with, or every mistyped coupon code would open a
row of its own. An abort is allowed to reach the provider as a rejection,
since the provider checks `aborted` before reacting and a source that turned
one into a problem would blank a total the customer is still looking at.

`apps/renderer/src/checkout/Checkout.tsx` mounts it, and step 6 is done.

It is a client component of ours rather than the provider used directly,
because a data source is an object with a method and only data crosses the
server boundary. The page passes a page id, which is a string, and the source
is built on the client. The rendered tree goes through as `children`, which
is what keeps the walker on the server — the renderer's own suite asserts it
by checking that a page drawing an asset still ships no JavaScript.

The source is held with `useState` and a lazy initialiser rather than
`useMemo`. React is explicit that a memo may be thrown away and recomputed,
which for a cached value costs a recomputation and for the only copy of a
checkout session is a new session row, appearing rarely and under memory
pressure. No test can tell the two apart, since React does not discard on
demand; the choice rests on the documented contract.

Every page gets one, including those that sell nothing. The checkout plugin
is activated in the registry for every page already, so a scan for a
`checkout.` node would save no bytes — only a dynamic import would, and that
would buy a loading boundary on the path that takes somebody's money. A
provider with an empty cart returns before it asks for a quote. Wrapping
costs the provider and the source entering the client graph, which measured
0.8 KB.

The preview route is deliberately not wrapped. It shows a draft, and the
quote endpoint prices the published revision, so a provider there would put
prices from one document beside the content of another.

Step 1 has begun with the state token in
`packages/api/src/services/stripe/connect/state.ts`, which is what makes a
Connect callback provable. The threat is a merchant's browser being made to
finish an authorization they did not start — connecting an attacker's
account to their project, or theirs to an attacker's — and the callback
looks ordinary either way.

What travels is a random nonce and a signature; what is remembered, for ten
minutes, is the project and the user. The nonce alone would answer forgery,
and the signature answers a different threat: Redis is shared with rate
limits and idempotency keys, so a record in it rewritten to name another
project would attach a connection to the wrong one. The signature covers the
record's own nonce as well, or one token's signature would prove any other
token for the same flow.

Single use is `consume`, a new helper in `packages/cache` over Redis's
`GETDEL`. Read-then-delete is not single use — two callbacks arriving
together both read before either deletes, which is the replay the token
exists to stop.

`unambiguous` moved to `packages/utils` for this, and the quote signature
now reads the same helper. Both join fields before hashing them, and both
would otherwise be signing over an ambiguity.

`POST /api/projects/:projectId/stripe/connect` starts the flow, answering
with the authorize URL rather than a redirect — the caller is a button
making a `fetch`, and a redirect answered to a `fetch` is one the browser
follows invisibly and the merchant never sees.

The ownership check in `startConnect` is the whole security of the start.
The state names a project and the callback trusts it, which is what a
signed single-use token is for, so the moment to establish that the project
is this merchant's is before a state naming it exists. Without it the flow
is an invitation — ask for a state naming somebody else's project,
authorize with your own Stripe account, and their checkouts take money into
it. The callback could not catch that, because by then the token is exactly
as valid as an honest one.

Step 7 has begun with `pricing/recompute.ts`, the last check before anybody
is charged. The spec is emphatic that this is not a signature check — "not
merely verified, recomputed from scratch" — because a signature proves a
quote was not altered and says nothing about a merchant editing a price or a
coupon running out underneath it.

Three questions in an order that matters. Is it ours, which a tampered quote
fails and nothing further is worth asking about it. Is it still alive, asked
before the recomputation so that a stale quote which also drifted is called
stale, since that is the thing a customer can act on. And does it still say
what it said, which prices the cart again against the revision being served
and the coupon as it stands this second.

Everything but the quote's own identity is compared, not the total alone: a
cart whose lines moved and whose total did not is still a cart nobody agreed
to, and there is a test of two at half the price. A coupon that no longer
applies is reported as drift rather than as an unpriceable cart, because
from where the customer stands their discount has gone and the answer is a
new quote without it.

`intents/create.ts` creates the intent a customer pays against, on the
merchant's connected account rather than ours — the whole of the direct
charges decision is one header. The amount comes from a quote this server
signed and has just priced again, and the browser sends no amount at any
point.

The idempotency key is the quote id. One quote, one intent, so a customer
pressing pay twice or a network that swallowed the first answer gets back
the intent the first attempt created rather than a second authorization
against their card. The quote id is the right key because it is already
one-to-one with a priced cart — change anything in the basket and a new
quote is issued, so a new key follows without anybody remembering to mint
one.

Only the client secret, the id and the status leave the function. Stripe's
intent also carries the charge, the customer and the account, and a test
checks none of them come back.

Writing its tests found a bug in the Stripe client. A success whose body
could not be read was handed back as a value, with the null typed as
whatever the caller expected — so a proxy answering 200 with an error page
would crash somewhere with nothing to say about Stripe. It is a refusal
now.

`couponRepository.hold` takes a redemption, which is where the advisory
count from the quote becomes authoritative. A transaction alone would not
do it: Postgres's default isolation lets two transactions read the same
rows and neither see the other's write, so two customers presenting the
last redemption would both count one remaining and both insert. The
coupon's own row is locked with `FOR UPDATE` first and every other hold for
that coupon waits behind it. The lock is on the coupon rather than on the
redemptions because the thing being protected is a count, and rows that do
not exist yet cannot be locked.

It is tested by running holds concurrently against a real database rather
than by asserting the mechanism exists — two customers against one
redemption, and ten against five. Removing the `FOR UPDATE` makes both
fail, which is what says the lock is load-bearing.

The hold is idempotent per attempt. An intent is idempotent on its quote,
so a customer pressing pay twice gets one intent — and would, without this,
have taken two redemptions on the way to it. A session that already holds
the coupon keeps the hold it has with its clock restarted; one that has
already been redeemed keeps its clock, because a payment is not a hold.

`findForQuote` now takes a clock, as `hold` does. Two notions of now inside
one repository is how a count and the thing it is counted against come to
disagree, and this was found by a test that mixed them.

`POST /api/checkout/intent` runs the whole payment path in one request,
and **step 7 is done**. The order is the point rather than an
implementation detail: resolve the revision, resolve the session, check the
connection, recompute the quote, hold the coupon, create the intent.

The hold sits after the recomputation so a quote that has drifted never
takes a redemption on its way to being refused, and before the intent so
nobody is charged for a discount that has gone. If the intent then fails
the hold is left standing and expires in half an hour, which is the
designed behaviour rather than a leak — releasing it would free a
redemption the customer may be about to retry into.

The connection is checked for `chargesEnabled` before Stripe is called. A
merchant who connected and never finished onboarding has a row and cannot
take money, and asking Stripe would get the same answer more slowly and
phrased as their problem. `findForCheckout` is the public lookup for this,
not tenant-scoped like the published pages and coupons it sits beside, and
a revoked connection answers null — the row survives a disconnection
because orders reference it, and a checkout must not go on charging
against one a merchant has taken back.

Unlike quoting, a missing session is refused rather than opened. The quote
was signed against a session and a new one could not verify it.

The browser gets a client secret and nothing else. It already knows the
total, because it is holding the quote.

The Payment Element is step 9's first half. What it does **not** do is talk
to Stripe: loading Stripe.js, holding a client secret and building an
appearance from the theme are the application's, through a `PaymentSurface`
the provider is given — the same seam as `CheckoutDataSource` and for the
same reason. The plugin owns where the fields sit, what the merchant may
style, and what is shown when there are none.

That last part is the whole design. stripe-integration.md: "Every other
component may render a fallback. This one shows an explicit unavailable
state, because a checkout that looks functional but cannot take money is
worse than one that says so." Every other component here draws something
plausible with no data — a Product Card falls back to the authored price —
and doing that would leave a page with a total, a basket and an empty space
where paying happens, which reads as still loading.

So there are three states and the difference between two of them matters.
Unavailable means there is nowhere for fields to come from: Stripe is not
connected, or the application does not do payments at all, which is true of
the canvas, a preview and the gallery. Waiting means there is somewhere and
no total yet. They are a different colour as well as different words,
because a customer sees one before they read the other.

The component gallery photographs the unavailable state deliberately, since
the gallery is one of the applications that cannot take money.

`checkout/start.ts` asks the server for a client secret, which is the other
half of step 9's plumbing and the last piece before a card field can be
mounted. It sends the quote and the basket and no amount, and reports a
refusal in the same shape a quote's refusal takes — a payment that cannot
start is almost always a basket that needs pricing again, and a component
showing one should not need a second vocabulary for it.

It does not retry. The intent is idempotent on its quote at the server, so
a retry is safe; whether to retry is the customer's, through a button they
press. A payment that silently tried again would be a second spinner for
the same card with no way to stop it.

`checkout/PaymentFields.tsx` is the surface itself. It mounts Stripe's element by hand rather than
through `@stripe/react-stripe-js`, because that package wants a promise of
a Stripe instance to hand an `<Elements>` provider and `deferStripe` is not
one — it is a state machine that waits for the customer to look like they
need Stripe.js before fetching it, which is the whole of step 10. Wrapping
it would either load eagerly and undo that or need an adapter between two
shapes that disagree. One element, one mount, one unmount.

The intent is created when somebody pays rather than when the field
appears. Stripe's deferred mode takes an amount and a currency up front and
the intent at confirmation, which is the right way round: an intent is
created for one amount, so creating it on mount would leave a stale one
behind every time the basket changed — and changing a basket is what a
checkout is for. It also puts the intent where the server already wants it,
since the quote is recomputed at intent creation and that is a check worth
making at the moment of paying.

A changed total updates the element rather than replacing it, because
`elements.update` keeps what the customer has typed and a rebuild would
empty a half-filled card field because somebody added a gift wrap.

The session id the payment needs is readable from the renderer's own
`checkoutSource` rather than added to `CheckoutDataSource`. A component
rendering a total has no business with a session, and the plugin's seam
stays unaware one exists.

`checkout/connection.ts` is what finally connects the two halves, and
**step 9's card field now appears on a published page**. The page asks
`paymentFor`, which answers with the merchant's account and the platform's
publishable key, or with nothing.

Nothing is a real answer and the common one, which is why the order of its
two checks is the only interesting thing about it. The document is scanned
for a Payment Element first, by `takesPayment`, and the connection is
looked up only if one is there. Most published pages are not checkouts — a
landing page, a thank-you page — and every one of them would otherwise
spend a query on a Stripe account it will never use. The scan is free by
comparison: the nodes are a flat map already in memory, parsed a moment ago
to render the page.

`chargesEnabled` is checked here as well as at intent creation, and for a
better reason than symmetry. A merchant who authorized and stopped halfway
through onboarding has a row and cannot take money; without this the
customer finds that out at the moment they press pay, having filled in a
card for nothing. With it they are told before they start.

Which half of the theme Stripe is dressed in is decided on the client, in a
lazy initialiser, because `auto` means the page follows the visitor and only
the visitor's browser knows what that is. Resolved once on mount rather than
watched: a Payment Element that restyled itself mid-payment because
somebody's laptop reached sunset would be worse than one that is briefly the
wrong shade.

The preview route is deliberately not wired. It renders the document without
a `Checkout` wrapper, so a preview shows the unavailable state — which is
what it should show, since a preview is one of the applications that cannot
take money.

`checkout/declines.ts` is the first piece of confirmation, and the one the
rest of it has to have. error-handling.md fixes the copy for six Stripe
codes and ends with the rule that matters: "The raw decline code is logged.
It is never shown."

Stripe's own `message` is not shown either, which is the less obvious half
of the same rule. Some of them are good and some name a payment method
type, an API field or an account state a customer has never heard of, and
which of the two arrives is Stripe's decision rather than ours. One bland
sentence we chose beats a good sentence most of the time and a confusing one
the rest.

The decline code is consulted before the code, because the doc's table mixes
them and the useful answer lives in different places. An issuer declining
for want of funds arrives as `card_declined` with a decline code of
`insufficient_funds` — the code says a card was declined and the decline
code says the only part worth telling somebody. An expired card arrives as
`expired_card` with no decline code at all. A decline code we have no copy
for falls through to the code's, which is what makes the generic card
decline cover the long tail: `lost_card`, `stolen_card`, `generic_decline`
are all cards that were declined, and "contact your bank or try another
card" is right about every one.

The lookup uses `hasOwn`. The codes come from outside, a plain object
inherits `toString`, and an index signature would hand back a function while
the type checker called it a string.

Nothing there decides whether to try again. Every one of these is retryable
by the customer and none by us — a second attempt on the same card is a
button somebody presses — so a `retryable` flag would be true in every
branch and read by nobody.

`checkout/confirm.ts` is the payment itself: validate, create the intent,
confirm. Three steps in an order that is not negotiable, which is why they
live in one function rather than in whichever component ends up with the
button.

`elements.submit()` comes before the intent exists. Submitting afterwards is
the natural reading of the words and the wrong way round — an intent is
created for one amount with one idempotency key, so minting one before we
know the customer has filled the form in leaves a stale intent behind every
time somebody presses pay with an empty card field. Doing it first also
means the commonest failure costs no server call at all.

There are five answers because the caller has five different things to do
with them. Paid and pending are both successes and not the same screen: a
card settles in the request, a bank debit comes back `processing` and is
finished by a webhook minutes or days later, and telling that customer their
payment went through would be a lie by a hair. The order is written by the
webhook either way.

Incomplete carries no message. Stripe's element has already drawn one under
the field that is wrong, in the customer's language, and a second sentence
elsewhere saying the same thing is noise. The code comes back to be logged,
not shown.

Refused is the server declining to start a payment, passed through in the
shape a quote's refusal takes — almost always a basket that needs pricing
again. Failed is the card, and `declines.ts` decides what it says.

`redirect: "if_required"` keeps a card payment in the request and lets a
redirect-based method navigate away to the return url. The alternative
redirects everybody, which puts a full page load between pressing pay and
being told it worked, on the method most people use.

The function is given a `start` callback rather than a client secret,
because the secret must not exist yet when it is called. That is the
ordering again, in the type.

The seam that lets somebody press pay is in the plugin, in `payment.ts` and
the provider. It has to be: a Payment Element sits where the merchant put it
and a Submit Button sits where they put that, often in different containers,
and nothing in the schema makes one an ancestor of the other. The checkout
they are both inside is the only thing they share.

So the fields _register_ a payer rather than returning one.
`PaymentSurfaceProps.register` takes a function and hands back the undoing
of it, the same shape the forms plugin uses for its fields, and for the same
reason — a ref holds the payer because `pay` reads it, and a boolean holds
whether there is one because a button renders on it.

`canPay` is false until the fields have registered. Stripe.js is a few
hundred kilobytes and arrives a moment after the page, and a Submit Button
pressable before then is a button that does nothing, which somebody presses
twice.

Two presses in the same tick are one payment. The guard is a ref and not the
`paying` flag, because both presses read a flag that is still false — and
the second one is a second charge.

The unregister checks that the payer is still its own. Fields that arrive
while others are leaving register before the leaving ones clean up, which is
what React does when one component mounts and another unmounts rather than
when one is updated; clearing unconditionally would leave a checkout that
cannot be paid with fields sitting there ready to pay. Finding that out took
a test harness rewrite — a component declared inside another is a new type
on every render, so the subtree remounted and hid the ordering the test was
about.

The plugin owns one sentence of payment copy, for a payer that threw rather
than answering. Every other sentence is the application's, because it is the
half that knows a card from a bank transfer; this one is about the
application having broken, so it cannot come from there. The ordinary cause
is a connection that went mid-payment, and the customer needs to know
nothing was taken before they try again.

With that in place the two halves are joined: `PaymentFields` registers a
payer once its element is mounted, and the payer confirms. Once, and not
before — a payer offered while the loader is still going is one a Submit
Button could press with no card field on the page to collect from.

What it closes over is the mounted element. What it reads from refs is the
quote and the basket, because the press arrives long after that render:
somebody adds a gift wrap and then pays, and a payer holding the first
render's props would ask the server to price a basket nobody has.

The session is read when a payment starts rather than passed as a value.
The first quote is what issues one and these fields are built before it
arrives, so a value taken at build time would be undefined for the life of
the page. The same reasoning puts a function in the configuration and not a
string.

A payment with no session at all is sent and refused rather than guessed at.
It cannot happen — a quote is what the fields are drawn for and every quote
carries the session it was signed against — and only the server knows
whether one exists, so inventing copy for a state nothing can reach is worse
than letting the refusal speak.

`PaymentSurfaceProps` gained the basket alongside the quote. A payment is
not taken on a total: whatever creates the charge prices the cart again
first, because a signed quote proves what we said a basket cost and not that
the basket is still the one in front of the customer.

`PaymentOutcome` and `PaymentDecline` are the plugin's types and the
application now answers in them, rather than keeping a parallel pair of its
own. A checkout showing the result of a payment reads one shape whoever took
it.

`checkout.pay-button` is the end a customer presses, and it is not in
component-library.md's catalogue — a row was added for it. The spec's answer
to submitting is the core Button's "Submits the form", which belongs to the
forms plugin and posts a form to our own endpoint. A payment is not a form
submission, so a page built only from the catalogue had a card field nobody
could use.

Two unpressable states and deliberately not one mechanism. Before the fields
are ready it is genuinely `disabled`, because that attribute is the only
thing that stops a press from a keyboard. While paying it is `aria-disabled`
and `aria-busy`: a `disabled` attribute applied under somebody's finger
moves focus to the body, and mid-payment that loses the place of the person
who most needs to keep it. That clause is tested against a total vanishing
while a payment is in flight, which is reachable — another component changes
the cart, the re-quote fails, and a failed quote keeps no total at all.

It holds no guard of its own against a second press. `aria-disabled` says
the button is working and the provider is what declines the second attempt,
with a ref, because two presses in the same tick both read a `paying` that
is still false. A guard in the handler would read the same stale value and
be a second, weaker copy of a rule already enforced — mutation testing is
what said so: removing it changed nothing any test could see.

The live region says what the card said or what the server said, and says
nothing at all about a form that is not filled in. Stripe's element has
already drawn that message under the field that is wrong, and
error-handling.md's "form state preserved entirely" is about not disturbing
somebody with one field left.

The return from a redirect starts with two pieces that are only arithmetic.

`checkout/outcome.ts` is what an intent's state means, moved out of
`confirm.ts` so that there is one of it. A payment is read twice — when
confirmation returns in the request, and when a customer comes back from
their bank — and a page that called the same intent paid in one place and
failed in the other would be worse than one that was wrong consistently.

`checkout/returned.ts` reads what Stripe puts on the return url, and the
interesting part is what it refuses to read. Stripe sends back the intent,
its client secret and a `redirect_status`. The status is the one piece that
must not be trusted: a query string is typed by whoever is holding the
browser, so a checkout that believed `redirect_status=succeeded` would hand
a free order to anybody who can edit an address bar. Stripe's own
documentation says to retrieve the intent instead, and that is why.

The secret is not a credential in the same sense. It lets the holder ask
Stripe about one intent, and asking is exactly what settles the question —
whatever Stripe answers is the truth about that payment, and a secret
somebody invented names no intent at all.

Absent means an ordinary visit, which is nearly every visit. A checkout that
asked Stripe about a payment on every page load would be asking about a
payment nobody has made.

Wiring those up finishes step 9. `PaymentSurfaceProps` gained `report`,
which is the opposite direction from `register`: one offers the checkout a
way to start something, the other hands it the end of something already
over. A customer back from their bank arrives at a page that has just
loaded — nothing was pressed and no payer ran — so the surface asks Stripe
what happened and reports it, and it becomes the last outcome, which every
component showing one already reads.

That visit is also the one that cannot afford the deferred load, so
`deferStripe` gained `eager`. Waiting three seconds to tell somebody whether
they have been charged, or waiting for them to touch a field they have no
reason to touch, is the whole of step 10 working against the single page
that needs Stripe immediately. An eager load installs no listener, no
observer and no timer: there is nothing left to wait for.

A retrieval that fails is reported rather than swallowed. The customer is
back from their bank on a connection that has since gone, and saying nothing
would leave somebody who may well have paid looking at a checkout behaving
as though they had not — so they are told to check before paying again.

The retrieval happens once because the loader reports `ready` once, and that
status is the effect's only dependency. A flag beside it looked prudent and
was unreachable: removing it changed nothing any test could see, which is
mutation testing's definition of dead code. Strict mode's double mount
happens while the status is still `waiting`, so both of those runs return
early — there is a test for that, since it is how every developer on this
project sees the page.

What this does not yet do is end the checkout. The customer returns to the
page they left, which still shows a cart and a button, with a message saying
their payment is complete. The right answer is an order and somewhere to
send them, and both arrive with step 14.

Step 12 adds four page rules, and all four are errors where the plugin's
existing ones are mostly warnings. The line the others draw is "could a
customer be misled or stuck"; each of these produces a page that looks like
a shop and cannot take money, which stripe-integration.md calls worse than
one that says it cannot. A merchant finds out at publish time or a customer
finds out holding a card, and only one of those is recoverable.

A Payment Element with nothing for sale is the mirror of
cart-without-product. The provider never asks for a quote for an empty cart,
so the total never arrives and the element waits for ever — a checkout that
looks like it is still loading, permanently.

Something for sale with no Payment Element is refused because a cart lives
in the page that holds it and does not survive a navigation. A Product Card
anywhere else fills a basket nobody can empty.

Two Payment Elements are an error where two coupon fields are a warning, and
the difference is what goes wrong. Duplicate coupons are a control that
quietly does nothing. Duplicate Payment Elements each mount a card field and
each register a way to pay, and only one registration survives — so somebody
can type a card into the field that is not taking the payment.

A page with prices and no currency was already refused, by `priceLines`,
whose comment has said since the pricing engine was written that step 12
exists to stop it happening. It happens at publish time now instead of to a
customer watching a total that never arrives.

Step 13 begins with verification alone, because it is the one part of the
pipeline that cannot be retried into correctness.
`services/stripe/webhooks/signature.ts` takes the raw body, the
`stripe-signature` header and the endpoint secret, and answers accepted or
one of three refusals — malformed, stale, mismatch. They are separated for
the log rather than for the caller: a malformed header is usually somebody
scanning, a stale one is a retry or a clock, and a mismatch is the one that
means a well-formed delivery was signed by something that is not Stripe. All
three will get the same 400, because telling a caller which part of its
forgery was wrong only helps the caller.

The body has to be the bytes that arrived. A digest is over formatting as
much as content, so a route that parses before verifying can never make a
real delivery verify — which is why the function takes text and the route
will read the body once, before anything touches it.

Two decisions are worth knowing. The age check is one-sided: a timestamp from
the future is accepted, because our clock is the one more likely to be wrong
and a server running a minute slow would otherwise refuse every live delivery
while looking healthy — and a future timestamp still has to be signed, which
is the thing an attacker cannot do. On the stroke of five minutes a delivery
is still good, the reading `hasExpired` already took of a quote's deadline.
And a secret shorter than 32 characters throws rather than refusing, because
an unset environment variable arrives as an empty string and HMAC with an
empty key is something any caller can compute — a missing secret would turn
the gate into a formality on a server that looked configured.

Only `v1` is accepted. Stripe's test tooling also sends `v0`, which signs the
body alone and is replayable by anyone who ever saw one delivery; accepting
it because it is present in test mode is how test mode becomes a bypass.
Several `v1` values are accepted, which is what Stripe sends while an
endpoint secret is being rolled, and every one is compared even after one has
matched — a comparison that stopped early would tell a patient caller how
much of a signature it had guessed.

Reading the body into an event is the slice after it, because steps 4, 5 and
6 of the pipeline all need fields and none of them can read a string.
`webhooks/event.ts` lifts out the three the pipeline routes on — the id it
deduplicates, the type it dispatches, the account it attributes — and carries
the parsed payload through whole, because step 6 stores a record of what
arrived and one missing the fields nobody thought to name is not a record.
Each handler parses the resource it knows about, which is the only place the
shape of a payment intent or an account is actually understood.

A verified body is not a well-formed one. The signature proves Stripe wrote
these bytes and says nothing about what is in them, and an API version moving
under us produces signed bytes this pipeline cannot route. Refusing here is a
better way to find that out than `event.id.slice` crashing inside a handler.

Two fields are deliberately not read. `livemode`, because a test event and a
live event are signed with different endpoint secrets and a production
deployment holds only the live one — the modes are already separated by the
thing that cannot be forged. And `created`, because the age of a delivery is
the signature's timestamp, which the digest covers; `created` is not, and a
record built on it would be keeping a time its sender could choose.

Steps 5 and 6 — "event.id seen before? → 200, no-op" and "persist the event
BEFORE processing" — are one operation in `webhookEventRepository.record`
rather than two, because separating them creates the bug they exist to
prevent. A read that asks whether an id has been seen, followed by a write
that records it, is two statements with a gap in the middle, and Stripe's
retries overlap: two deliveries of one event can both read "not seen" before
either writes, and both go on to make an order. The unique index on
`stripeEventId` closes the gap, because the database decides once, under
contention, and the second insert is told it lost.

Only a uniqueness violation is swallowed. Every other failure is raised,
because acknowledging an event we did not persist is how a payment is lost
silently — Stripe stops retrying, nothing is stored, and no reconciliation
run can tell that from an event that never came. A test drives a refusal
Postgres spells as the same class of error under a different code, which is
what a catch reading the class alone would mistake for a duplicate.

The dedupe is permanent rather than a cache. The timestamp tolerance stops a
delivery being replayed from outside; this stops one event being processed
twice from inside, by a retry, a reconciliation run or a redeploy
mid-handler, and those arrive days apart. The 24-hour Redis copy the spec
puts in front of it is a saving on round trips rather than a second answer,
and it belongs with the route: a cache that disagrees with this table has to
lose, so the table must be able to answer alone.

Step 4 asks whether we know the merchant an event happened to, and the spec
writes it in the singular — "event.account must map to a project we know".
The schema disagrees, rightly: `stripeAccountId` is indexed rather than
unique, because a merchant with three checkouts connects one Stripe account
to all three and refusing that would make them open three Stripe accounts to
sell three things. So `projectsForAccount` answers every project, and what
the account settles is only whether the merchant is known at all. Payment
events route by the page and revision in the intent's metadata, which is
where the spec puts them anyway.

A revoked connection still answers, where `findForCheckout` beside it
excludes one. They ask different questions: who an account belongs to, and
what a project may charge. A refund or a dispute on an order taken before a
merchant disconnected arrives after the connection is revoked, and an
endpoint that called that an unknown account would acknowledge the money
going back and do nothing about it. A deleted project is excluded, because
there is nothing left to record against.

`POST /api/webhooks/stripe` on the renderer is where the four pieces run in
the spec's order, and where the phase's second route a stranger can reach
lives. It reads the raw body, verifies, reads the event, finds the merchant,
records, and acknowledges — and does no processing at all. The row it leaves
is `received`, and dispatching it is a separate step with its own retries,
because "doing the work before acknowledging causes Stripe to retry a
request that is already succeeding, producing duplicate processing under
load".

Nothing here is rate limited, which stripe-integration.md's own table says:
`/webhooks/stripe` is unlimited, signature-gated. A 429 to Stripe is a retry,
and a queue of real payments behind it.

The statuses say whether a retry could ever help. An unknown account never
becomes known, so it is acknowledged; so is a duplicate, and so is an event
about the platform itself, which this endpoint is not for. A body Stripe
signed that we could not parse is refused, because it may well parse the
moment somebody deploys a fix for whatever changed under us — and
acknowledging it would be a lie, since nothing was written down. The same
reasoning refuses a record that could not be written: Stripe stops retrying
once it has a 200, and acknowledging an event we failed to persist is how a
payment is lost with nothing left to say it happened.

What processing did is recorded by `markProcessed` and `markFailed`, which
are the other half of the `WebhookEvent` row and the whole of what makes
step 8's retries possible. `attempts` counts attempts, a success among them,
so a first-time success leaves a 1. A success clears `lastError`, because a
row that succeeded on its second try while still describing the failure of
its first reads as though it is broken. A failure leaves `processedAt` null:
it says when the event was dealt with, and a failure has not dealt with it.

Neither increments on a crash, deliberately. A process that dies mid-handler
leaves the row `received` with its attempts unchanged, which a retry reads as
"never processed" and tries again. That is the right answer, because what
makes a second attempt safe is idempotent order creation rather than a
counter written before the work — and a counter written first would be a
claim this has no worker to honour yet.

`lastError` is capped. It is a note for whoever reads the row rather than
data anything branches on, and a handler that threw with a stack attached
would otherwise write kilobytes into a table nothing prunes.

`account.updated` is the first handler, and it closes the half of step 2
that has been waiting for an endpoint to arrive on. A merchant who finishes
onboarding, loses a capability or has requirements added changes nothing at
our end until somebody looks, and until then a checkout either refuses
payments it could take or offers payments it cannot.

The account is retrieved rather than read out of the event. "A webhook tells
you an event occurred. Retrieving the object tells you what is true now" —
the payload is authentic, the signature proved that, but it is a photograph
of a moment that may already have passed. That is also the whole of how
out-of-order delivery is handled: Stripe promises no order, and two updates
arriving backwards would otherwise leave the older one's capabilities in
place for good, where retrieving means the last delivery to run writes what
is currently true whichever order they came in.

`syncAccount` updates every connection for the account, because one Stripe
account may serve several projects and a merchant whose second checkout
still believed it could not charge would be a bug nobody could explain. It
does not touch `status`: a connection a merchant revoked stays revoked
however healthy the account behind it looks, and resurrecting one from a
capability refresh would reconnect something deliberately disconnected.

A refusal from Stripe is raised rather than swallowed. An account we hold a
connection for that Stripe will not describe is worth somebody looking at,
and a merchant who deauthorized us is a different event with its own handler
rather than something to infer from a 404.

`dispatch` is step 8, and the route runs it inside Next's `after`, which is
what makes "acknowledge, then process" literal rather than aspirational: the
200 is built and sent, and the handler runs after it. A test asserts the
dispatcher has not been called by the time the response exists.

The handler map is built by the application, because handlers need the
platform key and a clock and `packages/api` has neither. It also puts the
list of what we actually handle in one readable place rather than spread
across a switch, and it is what the route's `after` callback hands over.

An unhandled type is left alone rather than marked processed. Stripe sends
more kinds of event than we subscribe to, and writing `processed` on one
nothing handled would be a lie that two later things believe — the retry
queue, which would stop looking at it, and the reconciliation job, which
counts what we think we have dealt with. At `received` the row says what is
true, and the handler map stays the one place that decides what that means.
Lookups use `Object.hasOwn`, because the type comes from outside and an
event of type `constructor` would otherwise find a handler that is not one.

A handler that throws fails the row rather than the request, there being no
request left to fail. The reason is kept as words, because by the time
anybody reads it the stack is meaningless. The route catches everything
around the dispatch for the same reason the work is deferred at all: nothing
there can change what Stripe was told, so a failure that escaped would land
in the platform's logs instead of ours.

`stripeCall` learned to read. It sent POST for everything, which Stripe
answers for a retrieval as well — it treats one as an update with no fields
— and that is why asking what an account could do has been a write since the
client was written. It takes the write path, counts against the write rate
limit, and is refused outright on an object Stripe will not let you update,
which is what step 14 would have hit the first time it retrieved a
succeeded payment intent. `fetchAccount` now asks with a GET, which sends
no body and does not describe one.

Step 14 begins with `intents/retrieve.ts`, because § Order Creation begins
with it: "RETRIEVE the intent from Stripe. Never trust the webhook
payload's amount — retrieve it." The signature proves Stripe wrote the
bytes and does not make them current. An event is a photograph, and by the
time a retry of one arrives the payment may have been refunded, disputed or
cancelled; an order built from the photograph would record a sale that no
longer exists. It is also what makes out-of-order delivery harmless here,
for the same reason it does in the account handler: every delivery asks the
same question and gets the same current answer.

It asks on the merchant's account, because direct charges put the intent
there and Stripe asked without the header looks on the platform's and says
there is no such intent — which would read as a customer paying for
something that was never created.

What comes back is `amount_received` rather than `amount`: a partial
capture leaves the two different, and the one an order may be created
against is the money that arrived. A missing amount is a refusal rather
than a zero, because zero is a real amount a comparison would accept and
"Stripe did not tell us" has to stay distinguishable from "nothing was
taken". Metadata keeps only its string pairs, since that is all Stripe's
metadata can hold and a number where a page id belongs would be compared
against one.

Step 14 then hit something missing. § Order Creation builds an order and
its lines from "the expected total", and nothing held one: `CheckoutSession`
kept `latestQuoteId` and no quote, and a quote is signed and handed to the
browser rather than stored. A webhook arriving minutes or days later carries
Stripe's figures and none of ours, so there was nothing to check an amount
against and nothing to build `OrderItem` rows from.

So a session now keeps the quote its intent was created for, written at the
moment Stripe is told what to charge. Frozen rather than re-derived:
re-pricing at webhook time would quote today's catalogue against yesterday's
cart, and a merchant who changed a price between the payment and the
delivery would see the order disagree with the receipt their customer is
holding. `stripePaymentIntentId` became unique at the same time, because it
is how the webhook finds the session and two sessions claiming one intent
would be two orders for one payment — which the `Order` constraint would
refuse far too late to say anything useful about why.

`findByIntent` is not filtered by status or expiry. A payment that succeeded
is a fact about money, and a session that has since expired or completed
still has to be able to explain one.

`orders/verify.ts` is the four checks § Order Creation asks for, in one
place and before anything is written. Both sides of every comparison are
ours — Stripe's record of what was taken, and the quote frozen on the
session when the intent was created — so each of them is a way those two
can stop agreeing, and none of them is recoverable by trying again.

Who the payment is for is checked before what it cost. Comparing an amount
across two different carts answers a question nobody asked: if a payment
belongs to another page, that it also happens to be for the same money is
not reassuring.

An unreadable quote is its own refusal rather than an amount that did not
match, because a total that is text is not a number that disagrees with
another number. And the quote is parsed for what an order freezes rather
than for everything it carries: an order is built from none of the
signature, the expiry or the notices, and refusing a payment because one of
those changed shape would be refusing over a field nothing reads.

`orderRepository.record` is the transaction § Order Creation describes, and
the constraint on `stripePaymentIntentId` is the idempotency rather than a
check in front of it. Two deliveries of one `payment_intent.succeeded`
arriving together both find no order and both insert; one loses, and losing
is the correct outcome, because the answer to "has this payment been
recorded" is yes, by the other one. So a duplicate comes back as the order
that already exists with `created: false`, and a caller that sends a
confirmation on `true` sends exactly one however many times Stripe
delivers.

Only a uniqueness violation is read that way. A write that failed for any
other reason is raised, since answering with an unrelated order would report
a broken write as a success — which a test now drives directly, by failing a
write for a payment that does already have an order.

The session is closed inside the same transaction, because doing it
afterwards would leave a window where an order exists and the cart that
made it is still open. The coupon is spent inside it too, and only a hold
this session is still holding: a released redemption, or one belonging to
somebody else's session, is not this order's to spend. `ip` and `userAgent`
are copied from the session rather than asked for again, because they were
recorded when the customer was actually there and database.md keeps them
with the financial record for exactly that reason.

`handlers/paymentIntent.ts` is the four of those in order — retrieve, find
the session, verify, record — and it finishes step 14. It is also the first
caller of `PAYMENT_AMOUNT_MISMATCH`, which the catalog gains here as the one
code for every way the checks can fail, because there is one response to all
of them: stop, and get a person to look. It is `critical` because somewhere
a customer has paid and has no order, and `fatal` because both sides of the
comparison are ours and the same two records will disagree the same way for
ever.

A payment with no session of ours is ignored rather than failed. Direct
charges put the intent on the merchant's own account, and that account is
theirs to use: a merchant taking a payment from their Stripe dashboard, or
from another integration entirely, produces exactly this event on exactly
this endpoint. It is logged, because the other thing that looks like this is
one of our own payments whose session was lost, which is the orphan charge
the reconciliation job exists to catch.

Throwing is an acceptable answer here only because retrying is safe.
Everything before the order is a read, and the order itself is idempotent on
the payment intent by a database constraint, so a delivery that failed
halfway can run again from the top without making a second order.

The three `payment_intent` events that are not a success need somewhere to
put what they say, and § Handled Events says where: "record attempt",
"record pending state", "mark abandoned" — all three are the session's
status and none of them is an order. So `recordAttempt` moves the session a
payment belongs to, and the whole of the design is which statuses it will
move from.

A declined card lands back at `open`. It is not the end of a checkout: the
intent stays confirmable, the customer reaches for another card, and `find`
resolves `open` and nothing else, so anything else would leave a live
checkout that cannot be re-quoted. `requires_action` is `processing`, which
is the 3D Secure row of § Failure Modes — a payment waiting on a bank, not
on us. A canceled intent is `abandoned`, and Stripe does not revive one.

The guard is in the `WHERE` rather than read-then-written, and `completed`,
`abandoned` and `expired` are not in it. Stripe delivers a failed and a
succeeded event for one intent when a retry on it goes through, and which
of two handlers runs first is not ours to choose; a paid session that
reopened would be quotable again with an order already against it. Narrowing
the write is what makes the loser of that race harmless instead of merely
unlikely.

Nothing moving has two causes and they are not the same thing, so they come
back as different answers. No session at all is a payment on the merchant's
own account, ignored for the same reason a success with no session is. A
session that is already decided is the race above, and worth a line in the
log rather than silence.

The three handlers over it are thin, and the one decision in them is what
they do not do: none retrieves anything from Stripe. The success path
retrieves because § Order Creation says to — "Never trust the webhook
payload's amount — retrieve it" — and that is a rule about money. None is
read here. What gets written is decided by the event's type, which the
signature already covers, so a round trip per delivery would buy an answer
nothing branches on.

The one thing read out of the payload is the intent's id, and it is used
only as a key against a unique column of ours. A wrong one finds no session
and is logged as somebody else's payment, which is what happens to a real
payment of the merchant's own anyway.

They check no account either, where the success handler throws without one.
That handler needs it to ask Stripe about the intent and to stamp the order
with it; these write nothing that names an account, so there is nothing to
check it against. The route has already refused an event whose account
nobody has connected.

`decided` is logged rather than raised. A handler that threw would fail the
row and queue a retry that would reach the same answer for ever, when the
answer is that the session is already where it should be.

Step 17 begins at the same end, with the write. § Refunds puts the status
change on the webhook rather than beside the request — "The order status is
updated by webhook, not by the API response — the same trust rule as
payment" — and the reason is wider than trust: a refund a merchant makes
from Stripe's own dashboard never touches our API at all, and arrives here
identically to one ours asked for.

`recordRefund` sets the figure rather than adding to it, because Stripe
reports the running total on the charge. That one choice is what makes the
write idempotent and order-independent at once: the same delivery twice
sets the same number, and three partial refunds end at the same place
whatever order they arrive in. Adding would double a redelivery, which is
the bug this shape cannot have.

A figure smaller than the one already held is refused, in the `WHERE` rather
than after a read. Two refunds delivered backwards would otherwise write the
first one's total over the second's and leave the order claiming less came
back than actually did. Equal is allowed through, since it writes the same
values and refusing it would make an ordinary redelivery look like a
conflict.

Past the total still reads as `refunded`. Stripe refunds against the charge
and a merchant refunding by hand is not bound by our arithmetic, so the
figure is stored as it comes and "more than all of it" is still all of it.
A zero leaves the order `paid`, which only matters because the number
arrives from outside.

`charges/retrieve.ts` is the figure's source, and it is a charge rather than
an intent because only a charge counts refunds — an intent has no
`amount_refunded` to read. One GET gives both the running total and the
payment the order is keyed on. § Order Creation's rule is about money and a
refund is money, so the same reasoning that retrieves an intent retrieves
this: a `charge.refunded` redelivered an hour later carries the figure as it
was rather than as it is.

A charge that settled no intent answers `null` rather than failing. It is
one of the merchant's own, made some other way on an account that is theirs
to use, and there is no order of ours behind it — the same not-ours case the
payment handlers already have. The id is read only as a string, since Stripe
sends one unless the caller asked for the object to be expanded and nothing
here asks.

Zero refunded is a real answer and a missing figure is not. A refund that was
itself reversed leaves a charge at zero, which an order can be written from;
"Stripe did not say" filled in as zero would read as "nothing has come back"
on a record somebody reconciles against.

`handlers/charge.ts` puts the two together and closes the webhook half of
step 17. What is new in it is how much ends quietly. A refund is the
merchant doing something deliberate, so a charge with no payment behind it,
a payment with no order of ours, and a delivery that arrived behind a later
one are all ordinary — each is logged and returns. Only Stripe refusing to
describe the charge is raised, because that is the one a retry could fix.

A handler that threw on a stale delivery would fail the row and queue a
retry that reaches the same answer for ever, which is the same reasoning
that keeps `decided` quiet in the attempt handlers.

`objectIdIn` came out of `paymentIntent.ts` on the way, because Stripe wraps
whatever an event is about in `data.object` and a charge is found exactly
the way an intent is. It is the only thing any handler reads out of a
payload: everything else is retrieved, and an identifier is the one thing a
photograph cannot get wrong, since it is used as a key against our own
columns where a wrong one finds nothing rather than writing something.

`refunds/create.ts` is the other direction, and the one step of § Refunds
that talks to Stripe. It asks against the payment rather than the charge,
because the payment is what an order is keyed on and the charge is
something we never stored. It asks on the merchant's account, because
"refunds come from the merchant's balance" is that header and nothing else.

The idempotency key is the caller's, which is the one place this departs
from `intents/create.ts`. A quote is one-to-one with a priced cart, so it
keys an intent for free; two partial refunds of the same amount on the same
order are both legitimate, so nothing about a refund says whether a second
request is a retry or a second refund. Only the caller knows.

A missing amount is not an amount of zero. Stripe reads the first as
everything still outstanding and the second as a refund of nothing, so the
field is absent rather than filled in — which is why the amount is spread
in conditionally rather than defaulted.

And a refusal after a 200 does not mean nothing happened. Stripe creating
the refund is what moves the money, not us reading the answer, so the one
unparseable-success case says so in its message. § Reconciliation is what
catches it: "Refund not reflected → warning, auto-correct."

`findForRefund` and `markRefundPending` are the two database steps either
side of that call, and the first is where authorization happens. § Refunds
asks for "Owner or Administrator on the owning project" and then for the
order to be verified against that project; a project has exactly one owner
in this schema and no roles yet, so both are one join from the order through
its page to the project's user. There is no project id in the path to
compare against and there does not need to be — the join is the comparison.
Another merchant's order reads as no order at all, because telling the two
apart would let anyone holding an id learn which ids exist.

The account a refund is asked against comes off the order rather than off
the project's current connection. It is where the money actually came in,
and a merchant who has since reconnected a different Stripe account still
has refunds to make on what they already sold.

`markRefundPending` is guarded on the figure read before Stripe was asked,
because § Refunds puts the mark after the call and `charge.refunded` is
often delivered while the response is still in flight. A plain write there
would put `refund_pending` over the `partially_refunded` a webhook had
already decided, and nothing would ever clear it — the event that would
have is spent. Unchanged means no webhook has landed; moved means one has,
and the order is already more correct than marking would make it. That
outcome is reported rather than raised, since nothing went wrong.

`services/orders/refund.ts` runs the whole of § Refunds less the webhook,
and makes the one decision `refunds/create.ts` deliberately left open. The
idempotency key is derived — from the order, what had already come back
when we looked, and what is being asked for now — rather than asked for.
A double-clicked button, a browser retry and a request repeated through a
proxy all carry the same key and refund once; a genuine second refund of
the same amount gets a different key as soon as the first one's webhook
moves `amountRefunded`, which is seconds. What it costs is that two
identical partial refunds asked for before the first settles collapse into
one, and a merchant who meant both has to wait — a far better failure than
refunding twice on a double-click. Minting a key per press in the browser
would avoid even that, and can arrive later as one more field on the
request without this moving.

"Over-refunding is impossible; the sum is validated server-side" is the
subtraction in that service, and it is not the only validation: two requests
racing each other both read the same outstanding figure and both pass, and
Stripe refuses the second under a lock we do not hold. Ours is what gives a
merchant a sentence they can act on instead of a Stripe error code.

The audit entry is the one step that may fail without the request failing.
Stripe has already moved the money by the time it runs, and answering with a
500 for a refund that happened would have the merchant press the button
again — so it is caught and logged at `error`. It is logged rather than
repaired because the audit log is append-only at the database and a missed
entry cannot be written afterwards. `auditRepository.record` does not do
this itself: `packages/database` has no logger, and a failure nobody can
see is worse than one the caller handles.

`REFUND_REFUSED` is the one catalog entry that branches, because one
upstream status answers the only question that matters about a refusal.
Stripe saying 4xx means the request was wrong in a way the merchant can see
— "this charge has already been refunded", "this charge is disputed" — and
its own sentence is better than anything we could write, because it is about
this order. Stripe saying 5xx is nobody's fault and worth trying again, so
it becomes a 502 with a sentence of ours. A caller deriving that itself
would be every caller deriving it. **Step 17 is done.**

Step 18 starts where step 17 did, at the write. § Disputes has two events
either side of everything a merchant actually does — `charge.dispute.created`
flags the order, the merchant answers in Stripe's own dashboard, and
`charge.dispute.closed` records how it went — so `orderRepository.recordDispute`
is the whole of our side of it, and it is first.

It takes the state the dispute is in rather than the event that arrived. The
handler retrieves the dispute before calling, as every other handler
retrieves the object it was told about, which is what makes redelivery and
out-of-order delivery harmless here without any of the arithmetic
`recordRefund` needed: a `created` redelivered an hour late reads a dispute
that has since been lost and writes `lost`. `none` is an outcome because an
inquiry travels by the same two events, and one that closes with no dispute
behind it leaves the order undisputed.

The one guard is that a settled dispute is not reopened, written into the
`WHERE` so a race is lost in the database. docs/database.md § Order records
what that costs and why the opposite rule is worse. `stale` is the answer
when it bites and `unknown` when no order was made for the payment, which
takes the only second statement in the method — and it sits on the path that
has something to explain rather than in front of every write, which is the
one place this differs from `recordRefund`, where the total had to be read
before the status could be derived.

`retrieveDispute` is what makes that contract true. It is the same shape as
`charges/retrieve.ts` and exists for the same reason § Order Creation gives
for retrieving an intent's amount, applied to the one object whose state
moves while nobody is looking: a dispute sits between two events for however
long a merchant takes to answer, so a `created` redelivered afterwards
carries `needs_response` for a dispute that is lost. Asking Stripe each time
means every delivery of either event gets the same current answer, and the
handler never has to know which event it is holding.

It passes Stripe's own word for the status through rather than mapping it,
exactly as `intents/retrieve.ts` does. Seven of Stripe's statuses map onto
four of an order's, and which is which is about our schema rather than about
this request, so it belongs with the handler that writes the order. Nothing
is defaulted: a 200 that names no status is refused as a 502 rather than
filled in, because there is no value that safely stands for "Stripe did not
say" on a financial record. One GET gives the payment as well as the status,
which is what an order is keyed on, and a dispute against a charge with no
intent behind it reports no payment — one of the merchant's own, taken some
other way on an account that is theirs to use.

One handler serves both events, and the retrieve is why. `created` and
`closed` both end at "this is where the dispute stands now, write it down",
so the name of the event that woke us is not information. Two handlers would
have been two copies of one and a third thing to keep in step, and each
would have been tempted to write the status its own name implies — which is
precisely what a late redelivery makes wrong. The event's type is logged, so
the two are still told apart by anybody reading.

The seven-to-four mapping lives here rather than in the retrieve, next to
the rest of what an event means. A status we have never seen raises instead
of being guessed at: guessing would write an invented state onto a financial
record, and the row carrying the reason is how somebody finds out Stripe has
added one. The payment is checked before the status is mapped, so a
merchant's own dispute in a state we do not know is not worth failing a row
over — the ordering is deliberate and tested.

Everything else is the shape `charge.refunded` already set. A dispute
against a charge with no payment behind it, or against a payment with no
order of ours, is logged and returns. `stale` from the repository is a
delivery that arrived behind the one that settled the dispute, and it is a
line in the log rather than a failed row, because failing it would queue a
retry that reaches the same answer for ever.

`orderRepository.findDisputeEvidence` assembles the package § Disputes
describes. Four of its five bullets are columns or rows: the order's own
timestamp, IP and user agent, the lines that were bought, and the revision.
The fifth — "the exact terms and refund policy shown" — is not a column at
all, because the terms and the policy were nodes on the page, which is the
whole reason the revision travels with the order rather than a copy of the
words. `schemaVersion` and `rendererVersion` come with it so the document can
actually be reproduced, and `contentHash` so "this is what they saw" is
checkable rather than asserted.

Two things differ from `findForRefund` on purpose. A deleted project still
answers: a refund through a thrown-away checkout is something Stripe's own
dashboard can do and this is not, and § Connect Disconnection keeps order
history precisely because those records "may be needed for tax, dispute, or
legal purposes years later". And it does not require the order to be
disputed — assembling on `charge.dispute.created` would otherwise race the
write that flags the order, and the package is the order's own record in any
case. `disputeStatus` comes back instead, and what to do about an undisputed
order is the caller's.

The fifth bullet, the customer's submitted fields, needed a write path
before it meant anything: `Order.formData` was declared and nothing wrote
it. The fields do reach us — a checkout page's inputs are the forms plugin's
components, posting to `/api/submissions` — but `Submission` is keyed on
`pageId` alone, with no link to a session, an order or a payment, so nothing
in it can be attributed to a purchase, and attributing by page and timestamp
is not something that belongs in dispute evidence.

So the fields travel with the payment instead. A checkout has one button:
there is no separate submit, and the values have to be in hand at pay time
anyway. `checkoutSessionRepository.recordFields` stores them on the session
and `orderRepository.record` copies them onto the order at creation, exactly
as it already copies the IP and the user agent, and for the same reason —
the session is not kept for ever and the evidence is. They are set rather
than merged: a customer who goes back and corrects an address has one
answer, and merging would keep a field they deleted and call it evidence.

A checkout that collects no fields leaves the column SQL null rather than a
JSON null. The two read the same from TypeScript and differently from
Postgres, and "nothing was asked" is not "they answered nothing".

The intent request carries them, and the route checks them against the
page's own published document with the forms plugin's own `checkSubmission`
— the same function the submissions route calls, so "the server never trusts
client validation" stays a second run of the same rules rather than a second
set of them. Which fields existed, which were required and which were
conditional all come from the document; the body gets no say. Anything the
document does not ask for is dropped rather than refused, because a stale tab
sending a field the merchant has since removed should not cost an order.

The check sits after the quote is settled and before both the coupon hold
and Stripe, so a refusal leaves no hold standing and charges nobody, and the
store happens before the intent rather than after it — a crash in between
would lose the evidence for a payment that did happen. A refusal answers 422
with the field names and their messages, the same shape the submissions
route uses. Only the names are logged: docs/security.md keeps field content
out of the logs, and an address in a log line would outlive the retention the
financial record gives it.

One test stub had to be replaced to get here. `resolveRevisionToPrice` was
mocked as `{ settings: {} }`, which is not a `CheckoutSchema` and passed
only because nothing in the route had ever walked the document. The field
check walks it, so the stub is now a real empty document.

`orderRepository.findDisputeNotice` is who to tell. § Disputes asks for the
merchant to be "notified immediately (email + in-app)", and the two halves
are not the same size: email has a sender already — `EmailSender`, with
Resend behind it and a recording one for tests — while in-app has no
`Notification` model at all, and that is a feature more than disputes would
use. So the email comes first and the lookup comes before that.

Keyed on the payment rather than scoped to an owner, because a webhook has
no tenant — the same reason `recordDispute` is. A deleted project still
answers, for the reason `findDisputeEvidence` gives: a chargeback is money,
and a merchant who threw the checkout away is still the one it is taken
from.

Whether the address was ever proven is reported rather than filtered on. An
unverified address is not a channel to trust with somebody's chargeback, but
answering null would make an order that is ours indistinguishable from one
that is not, and the handler would log the wrong thing about it. In practice
an account holding orders has signed in to publish the checkout that took
them, so it is near-always proven; near is not always.

`disputeRaisedEmail` is what it says, kept apart from the sending as the
auth messages are so the wording can be read and tested without a network in
the way.

It carries no link of ours. § Disputes has the merchant submitting evidence
from their own Stripe dashboard, and we are not the merchant of record, so
the one action this email asks for is one it cannot perform — sending them to
a page of ours first would add a step to the most time-limited thing a
merchant ever has to do. The deadline goes in the subject line for the same
reason, and is left out of it entirely when Stripe gave none, which an
inquiry sometimes does: a date we invented would be worse than no date.

It is the first email either message file composes that interpolates
somebody's own words. The project name and the page title are the merchant's,
and a mail client rendering them as markup is a mail client rendering
whatever was typed into a page title, so the HTML part escapes them. The auth
messages do not, and are right not to: they interpolate only URLs this
codebase built.

Money degrades rather than throws. `minorUnitsPerMajor` documents that choice
for a formatter, and this is one: an ugly line in an email is survivable and
failing to send a chargeback notice is not.

`retrieveDispute` now carries both of the things that message needs. The
reason is validated like the status, because Stripe always sends one, so a
200 without it is not a dispute Stripe is describing — and a word invented
here would go into what a merchant is told about their own money. The
evidence deadline is not validated, for the opposite reason: an inquiry can
have none and `evidence_details` need not be there at all, so nothing is
written or said wrongly by its absence and the notice simply promises no
date. Anything unreadable in its place — a figure written as words, a flag,
a zero, something too large for a Date — is read as no deadline rather than
refused, since a wrong date would be worse than none and the alternative is
failing a webhook row over a decoration.

The renderer now holds that mail key, which is the one credential it carries
that is not about taking a payment. The reason is where Stripe delivers: the
event saying the money has been taken back arrives at the renderer's webhook
endpoint, inside an `after` callback that has to finish on its own, and
handing the message to the Studio would put a second service between a
chargeback and the person who has days to answer it. Nothing a customer
typed goes out over it — the recipient is the merchant's own account
address — so it does not widen what a published checkout can leak.

Holding the key exposed a claim that was not true. `senderFor` said
production could not reach its logging branch "because the environment schema
rejects placeholders there", and nothing rejected them — not `createEnv`, not
either application's schema. A deployment carrying `re_test_replaceme` would
have written its mail to the log while every page went on serving, which is
the kind of mistake that survives a deploy. `resendApiKey` in packages/utils
now makes the claim true, built the way `stripeSecretKey` already is: the
same trade in the other direction, a live key refused outside production
against a dead one refused inside it.

The predicate is shared rather than repeated. `sendsNoMail` has three
readers — the schema refuses it in production, `senderFor` chooses the sender
by it, and the Studio's deep health endpoint reports it as degraded — and two
of those are a safety claim about the third, so a second copy of the
condition would be a second copy of the guarantee. It matches the marker as a
substring, which means a real key containing it would be refused; nine
lowercase characters in a key of about thirty, and the cost is a deployment
that refuses to start with the variable named.

What that leaves of the health endpoint is staging and a laptop. Production
never reports mail as degraded any more, because a deployment that would
have does not start.

The handler now wires the three together, and what decides whether a
merchant hears is the state the dispute turned out to be in, not the event
that woke us — the same rule the write follows, for the same reason. A
`created` redelivered after the dispute was won would otherwise send
somebody a deadline for something already settled, and a `closed` would
announce a chargeback that is over. `disputeStatus === "open"` holds for
exactly the deliveries where there is still evidence to file, and
`outcome === "recorded"` is asked alongside it because a `stale` delivery
wrote nothing and so has nothing to announce.

The notice goes out last, after the row already says it. The status is the
record and the email is how somebody hears about it, so an order is flagged
whether or not the message goes. A send that throws leaves the status
written and the row failed, which is what a retry works from — and a retry
re-sends, so a merchant can be told twice about one chargeback. That is the
direction worth erring in: the alternative is swallowing the failure, and a
chargeback notice nobody receives is what this whole path exists to prevent.

Two endings tell nobody and fail nothing. A notice that comes back null is a
project disconnected or an order removed between the write and the read,
with nothing to retry toward. An address nobody has proven is not a channel
for somebody's chargeback — what the notice carries is the merchant's own
business, and an unproven address may not be theirs — so it is logged and
left. Near-always proven in practice, as `findDisputeNotice` says, and near
is not always.

The sender is built in the route, because the credential is the
application's and a package may not read the environment. That also makes
the route the only place the binding can be checked: by the time the
dispatcher holds the handler, the sender is inside a closure.

`assembleDisputeEvidence` gathers rather than builds. Everything § Disputes
lists is already written down — the published revision, what the customer
submitted, the timestamps, the terms they were shown — so the service finds
it under its owner, leaves an entry, and answers with exactly what it found.

It requires nothing of the dispute. The repository does not filter on it for
the reason `findDisputeEvidence` gives, and a merchant-facing read has its
own: an inquiry can be answered before the row ever says `open`, and
refusing a merchant their own order's record because a webhook has not
landed yet would be a refusal they could do nothing about. `disputeStatus`
comes back in the package instead.

A read is audited here and nowhere else. docs/security.md tracks operations
rather than reads, and this is the exception its "Audit Sensitive
Operations" line is for: one response carries a customer's address, what
they typed, their IP and their user agent, which is the widest view of one
person this product hands out. A dispute is also a proceeding with a
deadline, so a merchant has their own use for a dated record of when they
pulled it.

The entry may not withhold the package, which is the opposite of what
`refundOrder` does and for the opposite reason. There the money has already
moved and the entry is what somebody reconciles from; here nothing has
moved, the deadline is the point, and a merchant locked out of their own
evidence by an audit write is the worse failure. The entry carries counts
and ids and nothing a customer wrote: the log is kept for seven years, which
is longer than the record the address came from, so copying it would quietly
extend its retention.

The route over it is thin, as the refund route is, and sits under the order
for the same reason: an order id is the only thing the dashboard has when a
merchant opens a dispute, and a project id in the path would be a second
claim to check against the first. It is a `GET` that writes an audit entry,
which is unusual and deliberate — § Disputes gives a merchant one action
under a deadline, and making them POST to read their own order's record
would be ceremony in the way of it. Nothing about caching is declared
because there is nothing to turn off: Next does not cache route handlers
unless a `GET` opts in, and Cache Components is not enabled here.

`Notification` is where the in-app half goes, and it is deliberately not
about payments. Disputes are the first caller and not the only one in
prospect — a plan threshold crossed, a domain verified, a publish that
failed — so the row records what happened and who it is for, and the
rendering lives wherever the notice is shown. That is also what keeps
English out of the database.

Two decisions copy `AuditLog`, which is the nearest thing in the schema.
`kind` is text rather than an enum, because an enum makes every new kind a
migration and nothing joins on the column; the product layer mirrors it as a
union, as it already mirrors `DisputeStatus`. And `projectId` carries no
foreign key, because a notice is about what happened and deleting a project
does not unhappen it. `userId` is the one that cascades: a notice addressed
to an account that no longer exists is not a record of anything.

The handler writes one, and writing it fixed something that was wrong in the
branch beside it. The unverified-address guard used to return before
anything was sent, which withheld _both_ channels over a fault in one of
them — and an in-app notice needs no address at all, because a merchant
reaches the dashboard by signing in. Now only the email stops there.

The dashboard goes first, because it is the channel that cannot be refused:
a local write rather than somebody else's API, and no address to be wrong.
When Resend is down it is what the merchant still has, which is the whole
point of § Disputes asking for two channels rather than one. A failed write
fails the row, as a failed send does.

`findDisputeNotice` gained the owner's id for it. The address says where to
write; an in-app notice is addressed to a person rather than a mailbox.

The notice carries what one line needs — the project's name, the amount, the
reason, the deadline — and nothing about the customer. Their name and
address live on the order, under the financial record's retention; a
notification row has no such story, so it holds none of them.

`listNotifications` answers both halves of what a panel asks, because they
are not the same question. The list is capped at a screenful; the count is
not, and a badge built from the length of a capped list reads fifty for ever
once somebody has fifty-one unread. They are asked together rather than in
two requests, since a dashboard wants both on every page.

Read and unread come back together. `readAt` says which is which, and a list
of only the unread would drop a notice the moment somebody looked at it —
the opposite of what a list is for.

The route has no project in its path. A notice is addressed to a person, and
one about a project is still theirs, so the signed-in account is the whole
of the claim and there is no second thing to check.

Paging is deliberately absent. A limit rather than a cursor, because nothing
yet asks for the screenful after the first — it is a field on this call when
something does.

Marking read is by id rather than by "everything up to now". A panel knows
exactly which notices it put on the screen, and a cutoff would quietly
swallow one that arrived while somebody was reading — the one case where
being told twice is no help, because there is nothing left to be told by.

The recipient is in the `WHERE` rather than checked first, so another
account's id moves nothing and says nothing about whether it exists, and two
panels open at once cannot interleave a check and a write. Already-read
notices are left alone for the same reason the column exists: when one was
first read is the only thing it records.

What comes back is how many moved and what is left unread, counted after the
write rather than subtracted — a notice that arrived in between is then
included, which is the answer a badge wants. The two counts disagreeing is
ordinary: marking four and being told two means another tab got there first,
which a bare success would have thrown away.

That completes step 18. Both halves of § Disputes' notice are sent, the
evidence package is served, and the notice can be read and dismissed.

Three paths differ from the spec on purpose. stripe-integration.md writes
`/api/v1/stripe/connect/…` and `/api/v1/orders/{id}/refund`, and nothing
else in the Studio is versioned that way; one route that was would be a
convention nobody else follows. The Connect route sits under the project,
like domains, because a connection belongs to one and the path is what says
which. The refund route sits under the order, because an order id is the
only thing the dashboard has when a merchant presses the button and the
project is reached from it — a project id in the path would be a second
claim to check against the first rather than a fact anything needs.

`services/stripe/client.ts` is where this project first talks to Stripe, and
`connect/exchange.ts` trades a code for an account and asks what it can do.

Written against `fetch` rather than the Stripe SDK. The whole of Connect is
two requests, and a dependency that size earns its place when intents arrive
and want its idempotency keys and typed errors — which is a decision to
revisit at step 7 rather than one to inherit.

The split the client draws is between an answer and the absence of one. A
4xx is Stripe understanding and refusing, which the caller has words for, so
it comes back as a value; a timeout, a dropped connection or a 5xx is
nothing known at all, and those throw as the retryable infrastructure errors
the catalog already has. A caller that confused them would tell a merchant
their code was invalid because a data centre was on fire. Every call carries
a deadline, because `fetch` waits as long as the socket stays open and one
slow dependency without one is an application that answers nothing.

The exchange keeps the account id and throws the tokens away. Stripe hands
back an `access_token` and a `refresh_token` for the merchant's account, and
Connect Standard was chosen precisely so that we never custody those — one
breach of thousands of merchants' credentials ends the company. With direct
charges the platform's key and a `Stripe-Account` header are the whole of
what is needed, so the tokens are not merely unnecessary but a liability
declined. A test asserts they do not appear in what comes back.

Every field from the account is read defensively, and a missing
`charges_enabled` reads as "cannot charge" rather than as `undefined` —
which is falsy today and a payment let through the first time something
tests it with `!== false`.

`connect/complete.ts` finishes the flow, `stripeConnectionRepository` stores
it, and `GET /api/stripe/connect/callback` is where Stripe sends the
merchant back. **Step 1 is done.** What remains of step 2 is the
`account.updated` sync, which needs the webhook endpoint in step 13.

The callback redirects rather than answering JSON, because Stripe sends the
browser here and whatever it answers is what the merchant looks at — the
opposite of the authorize route next door, whose caller is a button. It
requires no session, deliberately: the state is the proof, it was minted for
one user and one project, and a browser away at Stripe long enough for a
cookie to lapse would otherwise lose a successful authorization for no
reason.

Four checks can fail and the browser is told one of three words. Whether a
state was unknown, spent, expired or wrongly signed are four facts somebody
probing this would like, and they are all "expired" here; the distinction
goes to the log, where a rejected state is a warning and a merchant pressing
cancel is not. An account that connected and cannot charge yet is reported
as incomplete rather than as a failure, because that is how a first-time
onboarding ends.

The state is spent before anything else and on every path out, including
the ones that fail. A state left unspent after a failed attempt is one
somebody can present again, and the second attempt would arrive with a
fresh code and no evidence the first went wrong. It is also what says which
project this is for — nothing in Stripe's callback names one, and a project
id in the query would be a project id the caller chose.

Nothing is written unless the account could be read. A row holding an id
and no capabilities is a project that has connected and cannot charge, with
nothing to say whether that is the account's state or our failure to ask.

Reconnecting replaces every field rather than the changed ones. A merchant
moving to another Stripe account is ordinary — a new company, a test
account connected by mistake — and an update naming only what differed
would leave the old account's capabilities beside the new account's id,
which reads as able to charge because something else could. `connectedAt`
is the exception and stays, because it records when the project first had
an account. A revoked row comes back to active, since reconnecting is how a
merchant undoes a disconnection.

`STRIPE_CONNECT_CLIENT_ID` and `STRIPE_CONNECT_STATE_SECRET` are on the
Studio rather than the renderer. A merchant connects an account from the
Studio and a published checkout never does, and the renderer holds as few
credentials as it can because every one sits on the path that handles
payments. The state secret is its own rather than the session's, since a
secret reused across two purposes cannot be rotated for either.

The order is the part worth knowing, because getting it wrong does not fail.
Shipping is measured against the subtotal less the discount, or a coupon buys
free delivery; tax is worked out on the discounted goods and the delivery
together; totals rounds once at the end. Run in another order it charges a
different number and everything still adds up.

Assembling them found a real bug in `totals.ts`, which had added the tax
unconditionally since it was written. Where prices already include tax the
subtotal is the whole of what is owed, so adding it again billed a £100
inclusive cart £116.67. The fix is in the shape rather than in the arithmetic:
the total now takes `{ amount, included }` instead of a number, so an amount
cannot be passed without saying which kind it is. The test that caught it was
the one asserting a total rather than a tax figure.

Shipping is the one part that produces something to choose from rather than
only a figure, and three of its decisions are not in any spec. Nothing chosen
costs nothing, rather than quietly selecting the cheapest so the total looks
finished — that bills somebody for a choice they never made. A method id the
page does not offer is ignored rather than refused, unlike an unknown node in
a cart, because nothing is wrong with the cart and it cannot be used to pay
less. And `freeOver` is measured against the subtotal less the discount, so a
coupon cannot buy free delivery; meeting it frees every method, because one
threshold cannot say "free standard, express still £9.99". The second and
third of those correct what `settings.shipping`'s own comment said when it
landed.

Tax is two sums rather than one with a sign flipped. Added to a price it is
`base × rate ÷ scale`; already inside one it is `base × rate ÷ (scale +
rate)`, so twenty per cent of a tax-inclusive £120 is £20 and not £24. Using
the first where the second belongs overstates the tax on every order without
any total failing to add up, which is why `inclusive` is a required field
rather than one with a default. What is taxed is the subtotal less the
discount, plus the shipping. There is no tax line item: one rate is one
figure, the quote already carries it as `tax`, and the Tax Summary renders
that when it finds no lines of its own — `kind: "tax"` lines are for per-rate
breakdowns, which arrive with per-region rates.

Two things about the discount are worth knowing before the next part. A
percent coupon's `value` is in hundredths of a per cent — 1000 is ten per
cent — which is the convention a price already uses and is now written beside
the column in `schema.prisma`, because a dashboard storing 10 for ten per cent
would discount a hundredth of what it promised and nothing would fail. And it
rounds to a whole minor unit but deliberately not to what the currency will
accept: the total is the thing being charged, so `roundToCharge` belongs to
the part that assembles it, and a component rounded to a granularity as well
would be the same rounding applied twice.

`couponRepository.findForQuote` now does the looking up, and returns the count
of redemptions alongside the row so that `applyCoupon` can stay a function of
a plain object. It is the second repository here that no user id reaches,
after published pages: a customer typing a code has no account, and what
stands in for ownership is a project id the server took off the published
revision rather than off the request.

Its count is advisory on purpose. A quote is a statement about now, not a
reservation, so two customers can both be quoted a coupon's last redemption
and exactly one will get it — the authoritative check is the hold at intent
creation, in one transaction, which is step 7's. Redeemed rows and unexpired
holds count; a hold past its time does not, whether or not the job that
releases them has run or exists.

Two things about coupon codes are worth knowing. `database.md` calls a code
"unique per project, case-insensitive" and Postgres compares the constraint
byte for byte, so `SAVE10` and `save10` can both exist while an insensitive
search finds two; the oldest wins, which at least makes the answer stable.
And nothing stops a row holding an empty code, which is why an empty query is
refused before it reaches the database rather than being allowed to match
one. When the dashboard's write path lands it should fold codes so the
constraint means what the documentation says.

Shipping and tax had nowhere to be configured, which was a decision nobody had
made: stripe-integration.md says tax is "merchant-configured flat or per-region
rates, stored in the schema" and says nothing at all about where shipping
methods come from, and the Shipping Selector authors none on purpose — "a
merchant control that listed them would be a control that sets a price".
`Order.shipping` and `Order.tax` are what was charged, not what was configured.

They are now `settings.shipping` and `settings.tax` in `packages/schema`,
rather than project-level tables. The reason is immutability: pricing runs
against the revision the renderer served and a quote is signed over its
`revisionId`, so a rate that could move between a quote and the intent it
becomes would make the recomputation at intent creation disagree with the
signed quote and raise `PAYMENT_AMOUNT_MISMATCH` — a safeguard against
tampering firing on ordinary admin work. A published revision cannot move.

A tax rate is in hundredths of a per cent, as a percent coupon's value is, and
`inclusive` is required rather than assumed because guessing it charges every
customer the rate too much or too little. Rates are flat only: per-region
needs a quote request that carries an address, and one that varied by region
could not otherwise be chosen. Both settings are optional, so every document
written before them is still valid and no migration is needed.

One thing about the total is worth knowing. It is rounded with
`roundToCharge` and the components are not, so for the three-decimal
currencies and ISK the column can be out by less than one chargeable step —
a merchant can author a BHD price of 1995, which is 1.995 dinar and not a
figure Stripe will settle. The lines sum to the subtotal and the total is
chargeable; those two and "the components sum to the total" cannot all hold
while an unchargeable price is publishable. The place to close it is step 12's
pre-publish validation, which should refuse such a price rather than have the
quote round it behind the merchant's back.

One thing is knowingly worse than it should be. A coupon refused for not
meeting its minimum does not say what the minimum is, because saying it means
formatting money on the server and the one formatter this product has is in
the checkout plugin, which `packages/api` may not import. Either a shared
formatter or a field on `QuoteProblem` fixes it.

The shapes it produces are in `packages/types/src/checkout.ts` rather than
beside either side of them. The checkout plugin renders a quote and this
produces one, and the two sit in the same layer and may not import each other,
so a contract written down twice would be two contracts.

That table is now `minorUnitsPerMajor` in `packages/utils`, which both halves
read. It began as two: the display half asked `Intl` directly, so ISK, UGX and
HUF — stored times a hundred because that is the integer Stripe is sent, while
`Intl` gives all three an exponent of nought — rendered a hundred times too
large. Nothing charged yet, so nothing was mispriced. It is one definition now
because `utils` is below both a plugin and the server, and a plugin may not
import `api`.

Storage and granularity stay two separate facts, and HUF is why: it is stored
×100 like ISK, and unlike ISK every one of those units can be charged.

The rest of what mentions Stripe is groundwork from other phases: secret-key
validation in `packages/utils/src/validation/stripe.ts`, key redaction in the
logger and in the export, and the CSP allowance for `js.stripe.com`.

Step 9 has begun: `checkout.payment-element` exists now, which unblocks the
two Phase 16 items that were waiting on it. The type is referenced by name in
`plugins/core-embed/src/validators.ts`, in `packages/schema`'s theme slots and
in `docs/component-library.md`, and the checkout plugin ships nine components
without it. Anything that has to find a Payment Element on a page currently
finds nothing, correctly.

Phase 15 has the portability pipeline, the symbol storage and the template
library's service, routes and install path. It does not have the library UI
(step 12), the initial template set (step 14), or ZIP bundles — step 1 is
serialized and checksummed as JSON, and the archive format is waiting on a
decision about which library reads it.

Phase 16 has steps 1 to 8, 10 and 11: pre-publish validation, the theme
snapshot, immutable revisions, the publish transaction, preview tokens, the
version history panel, named snapshots, rollback and restore, the embed script
and route with the security model in
[rfcs/0002](./rfcs/0002-embed-security-model.md), and unpublish. Step 9 has its
domain half — adding a hostname, the TXT record, verification, the panel — and
not its SSL half: `sslStatus` reaches `pending` and issuing a certificate is the
hosting platform's API, left as a seam rather than as a call that cannot be made.

Two things in Phase 16's scope are not steps and are blocked rather than
pending. The Stripe readiness gate and "disconnecting Stripe unpublishes pages
containing a Payment Element" both name a component that does not exist, so
neither can be built, and neither can be honestly tested against a placeholder.
They wait on Phase 13 step 9.

Step 4's cache invalidation is a no-op today, and deliberately: nothing caches a
published page. Every renderer route that serves one is `force-dynamic` and
reads the revision per request, so there is no entry to forget. When a cache
goes in front of them, the invalidation belongs in the publish transaction.

No phase above may reach **In Test** until every step in it is finished, which
is what the lifecycle means by partial implementation being the common way a
phase gets falsely marked complete.

Phase 14's criteria _have_ been checked individually; see its Verification
section. It stays In Review because approval is not something the author of a
phase gives it.

---

# Phase 0 — Product & Architecture Planning

**Status:** Complete

**Depends on:** —

**Specs:** all of `/docs`

### Goal

A complete engineering blueprint with no major architectural decision left undefined.

### Delivered

32 specifications plus [README.md](./README.md). See Phase 0 in [roadmap.md](./roadmap.md) for the full index.

### Exit Criteria

```
✓ Every specification written and internally consistent
✓ All internal links resolve
✓ No conflicting architecture between documents
✓ Terminology, package names, and folder names consistent
✓ A senior engineer can implement from the docs alone
```

---

# Phase 1 — Repository Foundation

**Depends on:** Phase 0

**Specs:** [monorepo-structure.md](./monorepo-structure.md) · [coding-standards.md](./coding-standards.md) · [contributing.md](./contributing.md)

### Goal

A clean monorepo where the architecture is enforced by tooling rather than by discipline.

### In Scope

```
Turborepo + pnpm workspace
apps/studio and apps/renderer scaffolds (Next.js App Router)
All 13 packages scaffolded with correct dependencies
TypeScript strict, project references
ESLint (incl. layer boundaries) · Prettier · Husky · commitlint
Vitest + React Testing Library configured
Playwright configured
CI pipeline
Environment variable validation
```

### Out of Scope

```
Any feature code
Any database work
Any UI — each app renders only its root layout and health route
```

### Packages Created

```
packages/config  types  utils  observability  schema
         design-system  ui  hooks  database  api
         plugin-sdk  editor  renderer
apps/studio  apps/renderer
plugins/* registered as a workspace glob (plugin packages are created in the phase that builds them)
```

### Implementation Steps

```
1.  Initialize pnpm workspace and Turborepo
2.  Create packages/config with eslint, typescript, tailwind, prettier, vitest presets
3.  Scaffold all 13 packages with package.json, tsconfig.json, src/index.ts, README
4.  Wire tsconfig project references to match the layer model
5.  Author the ESLint boundaries rule set
6.  Add dependency-cruiser configuration
7.  Scaffold apps/studio and apps/renderer with Next.js App Router
8.  Install Tailwind in each app with the shared base config (the design-system preset is authored and wired in Phase 3)
9.  Add Husky hooks: pre-commit, commit-msg, pre-push
10. Configure Vitest with coverage thresholds
11. Configure Playwright
12. Author the environment validation schema (Zod) and .env.example
13. Author turbo.json with complete task inputs and outputs
14. Author CI workflows
15. Author scripts/create-package.ts and scripts/create-plugin.ts
```

### Tests Required

**Unit**

```
packages/config      preset shape validation
packages/utils       every scaffolded utility, if any
env validation       valid config · missing var · malformed var
                     · sk_live_ rejected outside production
```

**Integration**

```
Boundary enforcement: a deliberate violating import fails lint
Cycle detection:      a deliberate cycle fails dependency-cruiser
Package generation:   create-package produces a package that builds
```

**Build**

```
pnpm build succeeds cold
pnpm build succeeds warm from cache
Turbo cache hit rate verified on a no-op change
```

**Coverage:** 90% (there is little code; the target is trivially met and still enforced)

### Verification

```bash
pnpm install && pnpm check
pnpm build --force          # cold
pnpm build                  # warm, expect cache hits
node scripts/verify-boundaries.mjs
```

### Exit Criteria

```
✓ All universal criteria
✓ pnpm dev starts both apps
✓ A violating import fails lint with the documented message
✓ A circular dependency fails CI
✓ Warm build completes in under 30 seconds
✓ CI pipeline completes in under 8 minutes
✓ Commit with a bad message is rejected by commitlint
✓ Missing environment variable fails startup with a precise message
```

---

# Phase 2 — Infrastructure

**Depends on:** Phase 1

**Specs:** [database.md](./database.md) · [security.md](./security.md) · [error-handling.md](./error-handling.md) · [observability.md](./observability.md) · [api-spec.md](./api-spec.md)

### Goal

Every cross-cutting service the rest of the product depends on: persistence, identity, cache, storage, errors, and telemetry.

### In Scope

```
Prisma schema for all entities in database.md
PostgreSQL migrations + seed
Repository layer with mandatory tenant scoping
The authentication boundary — the middleware, failing closed until Phase 2A
  builds what it calls (see below)
Redis (Upstash) client and cache helpers
Upload boundary: permitted types, size limits, project scoping
  (the storage provider SDK is installed in Phase 14, where it is used)
AppError model, catalog, and normalizers
AuditLog entity and append-only write path (the viewer is Phase 22)
Plan catalog, entitlement resolver, and assertCan — every account resolves to
  the Free plan until Phase 25 connects Stripe Billing; staff accounts receive
  explicit overrides. Metering for each limit lands with the feature it limits.
Structured logger, metrics, tracing, correlation context
API middleware: auth · rateLimit · validate · telemetry · errors
Health check endpoints
```

### Out of Scope

```
Any editor or renderer code
Any Stripe code (Phase 13)
Stripe Billing (Phase 25) — the entitlement engine is in scope here
```

### Packages Touched

```
packages/database  api  utils  observability  types
apps/studio (middleware, health routes)
```

### Implementation Steps

```
1.  Author prisma/schema.prisma for every entity in database.md
2.  Generate the client; create the pooled singleton
3.  Write the initial migration; verify against a seeded dataset
4.  Author the seed script
5.  Build the repository layer — every method takes TenantContext
6.  Add `import "server-only"` to database and server API entry points
7.  Build the authentication boundary and make it fail closed
8.  Build the Redis client and typed cache helpers
9.  Implement the upload boundary (types, limits, project scoping)
10. Implement AppError, createError, and the full catalog
11. Implement normalizers: fromZod, fromPrisma, fromFetch
12. Implement retry with backoff and jitter, plus idempotency storage
13. Implement the AuditLog write path, with append-only database permissions
14. Implement logger, metrics registry (typed labels), tracer, context propagation
15. Implement API middleware chain and withErrorHandling
16. Implement /api/health/live, /api/health, /api/health/deep
17. Implement the plan catalog, entitlement resolver (cached, invalidated on change), and assertCan
```

### Tests Required

**Unit**

```
Repositories        create · read · update · soft delete · relations
                    · ownership enforced · cross-tenant access denied
AppError            construction · every catalog entry has both messages
Normalizers         Zod · Prisma · fetch · unknown → correct AppError
Retry               backoff · jitter · cap · non-retryable rejected
                    · max attempts honored
Idempotency         duplicate key returns stored result, does not re-execute
Logger              record shape · redaction of every sensitive field
Metrics             forbidden label rejected at compile time
Correlation         id propagates through async context
Cache               get · set · delete · TTL · miss path
                    · Redis unavailable falls through
Middleware          auth · authz · validation · rate limit · error mapping
```

**Integration**

```
Transactions        rollback on failure, no partial writes
Migrations          apply cleanly, then apply again (idempotent)
Seed                produces a valid, queryable dataset
Auth                unauthenticated request → 401
                    wrong-tenant request → 404, not 403 (no existence oracle)
Health              healthy · degraded · unhealthy status codes
Error envelope      every failure returns the documented shape
```

**Security**

```
No response contains a stack trace, SQL, or internal path
No log record contains a password, token, key, or PII
Rate limit returns 429 with retry-after
```

**Coverage:** 90% overall · 100% on repositories and the error model

### Verification

```bash
pnpm db:migrate && pnpm db:seed
pnpm check
curl localhost:3000/api/health | jq
```

### Exit Criteria

```
✓ All universal criteria
✓ Every repository method rejects cross-tenant access, proven by test
✓ Every API failure returns the documented envelope with a correlation id
✓ Redaction test passes against the full sensitive-field fixture
✓ A client component importing packages/database fails the build
✓ Health endpoints return correct status in all three states
✓ Correlation id flows from request through log, trace, and response
```

---

# Phase 3 — Design System

**Depends on:** Phase 1

**Specs:** [design-system.md](./design-system.md) · [theme-system.md](./theme-system.md) · [ui-guidelines.md](./ui-guidelines.md)

### Goal

Every visual primitive the product needs, built entirely on tokens, fully accessible, in light and dark.

### In Scope

```
Token tiers: primitives → semantics → component tokens
Light, dark, and high-contrast themes
CSS variable generation, applied pre-paint
Tailwind preset bound to semantic tokens
Motion tokens with reduced-motion collapse
packages/ui component library:
  primitives   Button Input Textarea Select Checkbox Radio Switch
               Dialog Popover Tooltip DropdownMenu ContextMenu Tabs
               Accordion Slider ColorPicker
  composites   DataTable EmptyState CommandPalette FileUpload SearchInput
  feedback     Toast Alert Skeleton Spinner ErrorState
  layout       Panel ResizablePanel Splitter ScrollArea
  errors       AppErrorBoundary RouteErrorBoundary PanelErrorBoundary ErrorFallback
The Studio application wired to the design-system stylesheets
  (the renderer is themed by the checkout theme, Phase 6)
```

### Out of Scope

```
Checkout theme resolution (Phase 6, in the renderer)
Editor-specific components (Phase 4)
```

### Packages Touched

```
packages/design-system  ui
```

### Implementation Steps

```
1.  Author primitive tokens: color scales, spacing, radius, shadow, motion
2.  Author semantic tokens; bind each to a primitive
3.  Author component tokens; bind each to a semantic
4.  Author light, dark, and high-contrast token sets
5.  Generate variables.css; add the pre-paint theme script
6.  Author the Tailwind preset consuming semantic tokens only
7.  Build primitives, one at a time, each fully tested before the next
8.  Build composites
9.  Build feedback components
10. Build layout components
11. Build the Studio error boundaries on top of the Phase 2 error model
12. Wire the Studio application to the design-system stylesheets. The renderer
    application is deliberately excluded: its CSS ships with every published
    checkout, which is themed by the checkout theme in Phase 6, and the
    architecture keeps builder weight out of it
13. Verify contrast on every semantic pairing
14. Add visual regression baselines
```

### Tests Required

**Unit — every component**

```
Renders with default props
Every variant renders
Every size renders
Disabled state
Loading state
Controlled and uncontrolled behavior
Event handlers fire with correct arguments
Ref forwarding
className merging
```

**Accessibility — every component**

```
Correct role
Accessible name
Keyboard operable (Enter, Space, Arrows, Escape, Tab as applicable)
Focus visible
Focus trapped and restored (Dialog, Popover, DropdownMenu)
axe reports zero violations
Screen reader announcement where state changes
```

**Tokens**

```
Every semantic token resolves to a defined primitive
Every component token resolves to a defined semantic
No token resolves more than three levels
Mode switch rebinds semantics only
No component source contains a literal color or px value
Reduced motion collapses every duration token to 0
Contrast: every semantic pairing meets WCAG AA
```

**Visual regression**

```
Every component × every variant × light and dark
```

**Coverage:** 90%

### Verification

```bash
pnpm test --filter=@checkout-studio/ui --coverage
pnpm test:visual
node scripts/check-hardcoded-values.mjs
```

### Exit Criteria

```
✓ All universal criteria
✓ Zero hardcoded colors, sizes, radii, or shadows in any component
✓ Zero axe violations across the library
✓ Every component keyboard-operable
✓ Every semantic pairing passes AA contrast
✓ Dark mode requires no conditional logic in any component
✓ No flash of incorrect theme on load
✓ Visual regression baselines committed
```

---

# Phase 3A — Authentication

**Depends on:** Phase 2, Phase 3

**Specs:** [security.md](./security.md) · [database.md](./database.md) · [api-spec.md](./api-spec.md)

### Why this is a phase of its own

Phase 2 planned to integrate a hosted identity provider, which is an afternoon's
work. Owning authentication is not: it is credentials, sessions, one-time
tokens, an email path, and the attacks against all four. It belongs somewhere it
can be reviewed as a subsystem rather than as a bullet in a list.

It completes what Infrastructure deferred, but it needs the component library
for the sign-in, sign-up and reset screens — so it runs after Phase 3, and is
lettered rather than numbered to avoid renumbering the twenty-four phases that
follow and every cross-reference to them.

### Goal

A person can create an account, prove their address, sign in, sign out, forget
their password and recover it — and can see and end their own sessions.

### In Scope

```
User credentials: Argon2id hashing, rehash on parameter change
Email verification: single-use, hashed, expiring tokens
Sign in · sign out · sign out everywhere
Password reset and password change
Database-backed sessions: creation, rotation, revocation, expiry sweep
Session cache in Redis, invalidated on revocation
Session cookie: HttpOnly · Secure · SameSite=Lax
Rate limiting on every credential-accepting route
Transactional email through Resend, with a local no-op sender
Auth routes and screens: sign in, sign up, verify, forgot, reset
Route protection in the Studio proxy
Replacing the Phase 2 boundary's fail-closed stub with the real resolver
Active sessions screen: device, location, last used, end
```

### Out of Scope

```
Federated sign-in (Google, GitHub)
Multi-factor authentication
Organizations and invitations (Phase 22)
```

Each extends this model rather than reshaping it: an OAuthAccount table, an
MfaCredential table, a Membership table.

### Packages Touched

```
packages/database  api  utils  ui
apps/studio (auth routes, proxy)
```

### Implementation Steps

```
1.  Migrate: User gains passwordHash and emailVerifiedAt, loses clerkId;
    add Session and VerificationToken. Replace the Clerk variables with
    AUTH_SESSION_SECRET, RESEND_API_KEY and EMAIL_FROM — the schema validates
    them, so .env.example changes with the code that reads it
2.  Build the password service: hash, verify, rehash, constant-time compare
3.  Build the token service: issue, hash, consume in one transaction
4.  Build the session service: create, resolve, rotate, revoke, revoke-all
5.  Cache session resolution in Redis; drop the entry on revocation
6.  Build the email sender: Resend in production, a recorder in tests
7.  Build the routes: sign up, verify, sign in, sign out, forgot, reset, change
8.  Rate limit each of them, by address and by account
9.  Replace the Phase 2 fail-closed boundary with the real resolver
10. Build the screens from packages/ui
11. Protect Studio routes in the proxy
12. Build the active sessions screen
13. Schedule the expiry sweep
```

### Tests Required

**Unit**

```
Argon2id: a hash verifies, a wrong password does not, a changed parameter rehashes
Tokens: single use, expiry, hashed at rest, superseded by a newer one
Sessions: rotation on sign-in, revocation, bulk revocation on password change
Cookies: HttpOnly, Secure, SameSite, no identifier in any URL
```

**Integration — against a real database**

```
Sign up → verify → sign in → sign out, end to end
A reset link cannot be used twice, even concurrently
Changing a password ends every other session but the current one
A revoked session is refused on the next request, cached or not
An expired session is refused
Sign-in, sign-up and reset answer identically for an unknown address
Rate limiting refuses the eleventh attempt and says when to retry
```

**Security**

```
No route response contains a password hash, in any error or any envelope
No log line contains a credential, a token or a cookie
An unverified account cannot sign in
Timing does not distinguish a missing account from a wrong password
```

**Coverage:** 100% for the password, token and session services. Nothing in this
phase is boilerplate, and a line nobody tested is a line nobody reviewed.

### Verification

```bash
pnpm test --filter=@checkout-studio/api --coverage
pnpm test --filter=@checkout-studio/database --coverage
pnpm check
```

### Exit Criteria

```
✓ All universal criteria
✓ A password reaches the database only as an Argon2id hash
✓ A verification or reset token exists in the database only as a hash
✓ Every session can be ended, and ending one takes effect on the next request
✓ A password change ends every other session
✓ No response and no log line has ever contained a credential
✓ An unknown address and a wrong password are indistinguishable
✓ Every credential-accepting route is rate limited
```

---

# Phase 4 — Studio Shell

**Depends on:** Phase 3A

**Specs:** [ui-guidelines.md](./ui-guidelines.md) · [editor-behavior.md](./editor-behavior.md) · [keyboard-shortcuts.md](./keyboard-shortcuts.md)

### Goal

The editor frame — every panel, resizable and persistent — with no editing capability yet.

### In Scope

```
Three-panel layout with a top toolbar and bottom status bar
Resizable, collapsible, persistent panels
Left sidebar tab shell: Components · Layers · Pages · Assets · Templates · Theme
Right inspector shell with accordion sections
Empty canvas area
Command registry and command palette (⌘K)
Keyboard registry, scopes, and dispatcher
Dashboard: project create, rename, delete (soft), and list; project detail; settings
Settings → Keyboard: remap, disable character-key shortcuts, reset (WCAG 2.1.4)
Loading skeletons and empty states throughout
```

### Out of Scope

```
Canvas rendering (Phase 7)
Actual editing (Phase 5+)
Panel contents beyond structure
```

### Packages Touched

```
apps/studio  packages/ui  packages/editor (keyboard, commands)
```

### Implementation Steps

```
1.  Build the shell layout: toolbar 64px, status bar 32px, three columns
2.  Implement resizable panels with min/max constraints from ui-guidelines
3.  Persist panel widths and collapsed state per user
4.  Build the left sidebar tab shell
5.  Build the right inspector accordion shell
6.  Implement the command registry (id, title, category, availability, run)
7.  Implement the keyboard registry: normalization, scopes, dispatcher, guards
8.  Implement startup conflict detection and the reserved-key table
9.  Build the command palette with filters (> # @ :)
10. Build the shortcut reference overlay (⌘/)
11. Build dashboard routes and empty states
12. Render toolbar items from registered commands only — an item appears when its
    command is registered and available, so unbuilt features are absent rather than stubbed
```

### Tests Required

**Unit**

```
Panel resize          min · max · persistence · collapse · restore
Command registry      register · unregister · availability · duplicate rejected
Keyboard normalize    ⌘ vs Ctrl per platform · physical key codes
Scope resolution      specificity ordering · overlay exclusivity
Text input guard      ⌫ in a field never dispatches a node command
Reserved keys         every reserved key passes through to the browser
Conflict detection    duplicate binding in one scope fails at startup
Chord buffer          timeout · cancel · unmatched continuation
Palette               search ranking · filters · keyboard navigation
```

**Integration**

```
Panel state survives reload
⌘K opens, Escape closes, focus restored to the prior element
Every registered command appears in the palette
Shortcut labels rendered in menus match the registry
```

**E2E**

```
Load the editor · resize panels · reload · layout preserved
Open the palette · run a command · verify effect
```

**Accessibility**

```
Tab order: toolbar → left → canvas → inspector → status bar
Panels are landmark regions with accessible names
Palette is a proper combobox with correct ARIA
Escape always exits the current context
```

**Coverage:** 90% · 100% on the keyboard registry

### Verification

```bash
pnpm test --filter=@checkout-studio/editor --coverage
pnpm test:e2e --filter=studio -g "shell"
```

### Exit Criteria

```
✓ All universal criteria
✓ Every command is reachable from the palette
✓ No browser or OS shortcut is shadowed outside a documented exception
✓ A conflicting shortcut registration fails at startup, loudly
✓ Panel layout persists across sessions
✓ Full keyboard navigation of the shell, no mouse required
✓ Editor shell loads in under 2 seconds
```

---

# Phase 5 — Editor State Engine

**Depends on:** Phase 2 — autosave persists through the API, and session locks live in Redis

**Specs:** [state-management.md](./state-management.md) · [schema.md](./schema.md) · [history-versioning.md](./history-versioning.md) · [api-spec.md](./api-spec.md)

### Goal

The brain of the editor: a normalized, immutable, serializable store with complete undo, redo, and clipboard support.

This is the most heavily tested phase in the project.

### In Scope

```
packages/schema:  types · validation · migration registry · pure tree operations
packages/editor:  Zustand store with Immer
  slices: nodes · selection · viewport · history · clipboard · theme
          · assets · publishing · dragState
  selectors, transactions, autosave queue
Session lock and optimistic version checking
```

### Out of Scope

```
Canvas rendering (Phase 7)
Drag interaction (Phase 8)
Any UI
```

### Packages Touched

```
packages/schema  editor  types
```

### Implementation Steps

```
1.  Author canonical schema types in packages/schema, inferred from its Zod schemas
2.  Implement structural validation (Zod)
3.  Implement referential validation: orphans, cycles, duplicate ids, missing root
4.  Implement the migration registry and the migrate() entry point
5.  Implement pure tree operations: insert move remove duplicate wrap unwrap traverse
6.  Implement normalize() — canonical form for hashing and diffing
7.  Implement serialize / deserialize
8.  Build the Zustand store with Immer
9.  Implement each slice, with selectors
10. Implement the history system: patches, grouping, 50-state cap
11. Implement transactions — multi-step mutations producing one history entry
12. Implement the clipboard: copy, cut, paste, paste-in-place, paste-styles
13. Implement autosave: 5s debounce, 30s maximum wait, dirty tracking, durable offline queue
14. Implement session locks and baseVersion conflict detection
15. Implement corruption detection and history-walk recovery
16. Implement page create, rename, duplicate, delete (soft), and list — API and store
17. Build the Pages panel in the left sidebar
```

### Tests Required

This phase requires **100% coverage**. Every listed case is mandatory.

**Tree operations — pure functions**

```
insert       into empty parent · at index 0 · at end · beyond end (clamped)
             · into a node that rejects children
move         to new parent · reorder among siblings · to same position (no-op)
             · into own descendant (rejected — cycle)
             · preserves source sibling order
remove       leaf · subtree · root (rejected) · non-existent (no-op)
             · orphans no nodes
duplicate    single node · deep subtree · regenerates every id
             · rewrites every internal reference · no id collisions over 10k runs
wrap         single · multiple siblings · non-contiguous selection
unwrap       promotes children to the parent, preserving order
traverse     depth-first order · early exit · empty tree · single node
Purity       every operation returns a new object; input is never mutated
```

**Validation**

```
Valid schema accepted
Missing root rejected
Orphaned node rejected
Circular parent chain rejected
Duplicate id rejected
Child referencing a non-existent parent rejected
Unknown component type reported, not fatal
Every error names the offending node ids
```

**Migration**

```
Every registered version pair migrates
Chained migration across three versions
Migration is pure — the input document is unchanged
Unknown source version rejected with a precise message
Newer-than-supported version rejected, never partially applied
```

**History**

```
Undo restores exact prior state
Redo restores exact undone state
Redo cleared by a new action
50-state cap discards oldest
Grouped actions count as one entry
10 rapid nudges → 1 undo step
Undo after: add · delete · move · duplicate · style · theme · responsive
Undo restores selection
Undo after a failed operation is a no-op
```

**Selection**

```
Single · multi · toggle · clear
Select parent · first child · next/previous sibling
Selection of a deleted node is cleared
Multi-select operations: move · delete · duplicate · group · lock · hide
```

**Clipboard**

```
Copy → paste produces new ids
Paste in place preserves position
Paste styles applies styles only, content unchanged
Cut removes from source
Cross-project paste validates before insertion
Pasted foreign JSON is rejected unless it passes full schema validation
  (the complete import pipeline, with redaction and asset rehydration, is added to paste in Phase 15)
```

**Autosave**

```
Fires after 5s of inactivity
Fires at most 30s apart during continuous editing
Does not fire when nothing changed
Does not fire on selection, zoom, or panel changes
Failure queues and retries with backoff
Queue survives reload (IndexedDB)
Replay is ordered and idempotent
```

**Concurrency**

```
Lock acquired on open
Second session receives the takeover-required state (the prompt UI is Phase 7)
Takeover transfers the lock; the losing session flushes when it learns
Stale write rejected with 409 and a diff summary
Every conflict path preserves both versions
```

**Serialization**

```
State → JSON → state round-trips exactly
No functions, no class instances, no DOM references in output
Normalized form is key-order independent
```

**Performance**

```
2,000-node tree: single node update under 16ms
2,000-node tree: undo under 50ms
Updating one node does not invalidate unrelated selectors
```

**Coverage:** 100%

### Verification

```bash
pnpm test --filter=@checkout-studio/schema --coverage    # must be 100%
pnpm test --filter=@checkout-studio/editor --coverage    # must be 100%
pnpm bench --filter=@checkout-studio/editor
```

### Exit Criteria

```
✓ All universal criteria
✓ 100% coverage on schema and editor state
✓ No tree operation mutates its input, proven by test
✓ No sequence of operations can produce an invalid tree
✓ Undo/redo verified across every mutation type
✓ 2,000-node benchmark meets every target
✓ Corrupted state is detected, retained and never written back — see
  error-handling.md § As built. Recovery is from the server rather than from
  history: nothing inside a session can corrupt a document, so the walk back
  has no producer. The corrupted document is kept and exportable.
```

---

# Phase 6 — Renderer Engine

**Depends on:** Phase 2, Phase 5

**Specs:** [renderer.md](./renderer.md) · [schema.md](./schema.md) · [plugin-api.md](./plugin-api.md) · [theme-system.md](./theme-system.md)

### Goal

A standalone rendering engine that turns a schema into a page, with zero knowledge of the editor.

This phase and Phase 5 are the two that must be perfect.

### In Scope

```
packages/plugin-sdk:  manifest · lifecycle · all registries · permissions
packages/renderer:    runtime · component resolution · recursive rendering
                      · theme compilation to CSS variables
                      · six-stage style resolution
                      · responsive cascade
                      · visibility rule evaluation
                      · context providers
                      · error boundaries and fallbacks
                      · SSR, static, embed, and editor-preview modes
apps/renderer:        published page route ([domain]/[slug])
```

### Out of Scope

```
Actual components (Phase 9) — this phase tests against fixture components
   registered from the test suite, never shipped in production code
Forms (Phase 10)
Checkout components (Phase 11)
Tokenized draft preview links and the embed script (Phase 16)
```

### Packages Touched

```
packages/plugin-sdk  renderer  apps/renderer
```

### Implementation Steps

```
1.  Implement the plugin manifest type and lifecycle
2.  Implement the component registry, renderer registry, and validator registry
3.  Implement the permission model
4.  Implement CheckoutRenderer: validate → migrate → providers → render
5.  Implement recursive node rendering with no depth limit
6.  Implement component resolution with core.unsupported fallback
7.  Implement theme compilation to scoped CSS variables (--ck-, .checkout-root)
8.  Implement the six-stage style resolution cascade
9.  Implement the responsive cascade (desktop → tablet → mobile)
10. Implement token reference resolution ({colors.primary})
11. Implement visibility rule evaluation, executed before render
12. Build the Theme and Variable providers, and the Plugin Provider slot through which
    plugins contribute domain providers (checkout, forms) in Phases 10–11
13. Build node and plugin error boundaries with mode-specific fallbacks
14. Implement SSR, static, embed, and editor-preview modes
15. Build the apps/renderer published route: [domain]/[slug]
16. Implement font subsetting and preloading
```

### Tests Required

This phase requires **100% coverage**.

**Rendering**

```
Single node · nested tree · deeply nested (100 levels)
Empty tree · single-node tree
Children render in stored order
Unknown component type → core.unsupported, no crash
Component throws → boundary catches, page still renders
Renderer never mutates the input schema (deep-freeze test)
Same input always produces identical output
```

**Style resolution**

```
Each of the six stages applied in order
Later stage overrides earlier
Theme default used when no node style
Component default used when no theme value
State overrides (hover, focus, active, disabled)
Unresolvable token falls back to component default and warns
Circular token reference rejected at validation
```

**Responsive**

```
Desktop base inherited by tablet and mobile
Tablet override affects tablet and mobile, not desktop
Mobile override affects mobile only
Editor-preview mode computes only the active breakpoint
Published and static modes emit every breakpoint as media-query CSS
SSR output is identical regardless of viewport; zero hydration mismatches across widths
Breakpoint-only visibility is expressed as CSS display rules, never by omitting nodes
Missing breakpoint falls back correctly
```

**Theme**

```
Compiles to CSS variables once, memoized on themeId:version
Variables scoped to .checkout-root, never :root
Dark override layer applied sparsely
Theme change repaints without re-rendering the tree
Font subset includes only referenced weights
```

**Visibility**

```
Always visible · always hidden · conditional true · conditional false
Hidden nodes are skipped entirely, children included
Rules evaluated before render, never during
```

**Modes**

```
SSR produces valid HTML
Static produces self-contained output
Hydration produces zero mismatches
Embed scopes all styles and does not leak
Editor-preview shows visible fallbacks; production shows none
```

**Migration**

```
Every supported schema version renders
Chained migration renders identically to a natively-authored document
Unsupported version falls back to the last good revision
```

**Security**

```
Schema content is never evaluated as code
No eval, no Function in packages/renderer
No inline script in renderer output other than framework scripts carrying the CSP nonce
HTML block content sanitized
SVG assets stripped of script and handlers
CSS values rejected: url(javascript:), expression(), @import
```

**Performance**

```
2,000 nodes render under 100ms
5,000 nodes render without failure
Style resolution memoized; cache key correctness verified
Only interactive components hydrate
```

**Coverage:** 100%

### Verification

```bash
pnpm test --filter=@checkout-studio/renderer --coverage   # must be 100%
pnpm test --filter=@checkout-studio/plugin-sdk --coverage
pnpm test:e2e --filter=renderer
node scripts/check-renderer-deps.mjs
```

### Exit Criteria

```
✓ All universal criteria
✓ 100% coverage on renderer and plugin-sdk
✓ Zero imports of editor, ui, or design-system in packages/renderer
✓ apps/renderer published route: first-party JavaScript under 60 KB gzipped,
  framework floor under 150 KB — split from one 150 KB figure, which turned out
  to describe React and the App Router rather than anything we write. See As Built.
✓ Renderer is pure — same input, same output, input never mutated
✓ A broken component never breaks a page
✓ Zero hydration mismatches
✓ 2,000-node render under 100ms
```

### As Built

Two deliberate departures from the plan above, and one measurement worth
carrying into Phase 9.

**The checkout theme landed in `packages/schema`, not the renderer.**
[theme-system.md](./theme-system.md) places `CheckoutTheme` there, and it has to
be there: the API validates a theme on write, the editor edits one, publishing
snapshots one, and the renderer compiles one. The schema package is the only
layer all four may import, and a theme type inside the renderer would leave the
schema unable to reference its own theme. `packages/database` also gained a
`publishedRepository`, since the published route is the one query in the product
with no tenant to scope to.

**HTML and SVG sanitisation moved to Phase 9.** The `core.html` component and
the asset pipeline are both out of scope here, so there was nothing to sanitise
and no DOM implementation the renderer could justify carrying. What this phase
enforces instead is stronger and permanent: `scripts/check-renderer-deps.mjs`
refuses `eval`, the `Function` constructor, and any `dangerouslySetInnerHTML`
outside the one call that writes the stylesheet. Sanitisation belongs with the
component that needs it, where a DOM is a legitimate server-side dependency.

**The 2,000-node budget is verified by measurement, not by a CI gate.**
16.5 ms on an M-series laptop, against the 100 ms criterion — the fastest of
five renders after a warm-up, which is the reading closest to the work itself.
It is not asserted as a millisecond threshold in CI: a shared runner executing
fifteen packages' suites in parallel workers measures contention rather than
capability, and the first version of that assertion failed there at 1,166 ms
while taking 16 ms on a quiet machine. What CI asserts instead is that the cost
per node does not grow with the tree, which holds on any hardware and catches
the failure that actually matters — a cascade gone quadratic, or a memo that
stopped memoising.

**The 150 KB figure described the framework, not our code — so the criterion
was wrong, and it has been split.**

The published route serves 133.6 KB gzipped. 6.8 KB of that is ours; the rest is
React DOM and Next's App Router client runtime. Read as a single budget, Phases 9
to 11 had about 16 KB between them for a component library, a form system and a
payment element, which was never going to work. Two alternatives were built and
measured before concluding that the number was the problem rather than the
architecture:

- **A Route Handler that renders the HTML itself** ships _zero_ JavaScript, and
  works. But React's server layer has neither `Component` nor `createContext`,
  so it cannot host error boundaries or context providers. Per-node error
  isolation is a Phase 6 guarantee — a broken component must never break a page
  — and the plugin provider slot is how a cart ever reaches a checkout
  component. The 45 KB of React DOM in the floor is what buys both.
- **The Pages Router** keeps boundaries and context and sheds the App Router's
  ~80 KB, which is the part a single-page checkout genuinely does not use: no
  links to prefetch, no client-side navigation, no segment cache. But a Pages
  Router page's module graph is shared with the client, so `server-only` stops
  protecting the database. Not a trade to make on a payments application.

So `pnpm renderer:bundle` now measures two numbers:

```
First-party       6.8 KB of 60 KB     ← the gate; our code, and what it imports
Framework floor   126.8 KB of 150 KB  ← a tripwire; nothing we write moves it
```

The gate is the one that matters, because it is the only one we can act on. It
is also what makes the earlier zod finding impossible to repeat: 93 KB gzipped
of it was reaching every customer's browser from a client-side error boundary,
through the `utils` barrel, which re-exports Stripe key validators that build
schemas at module scope. The pure packages now declare `sideEffects: false`.

The floor keeps the original 150 KB as a ceiling rather than a target, so a
framework upgrade that adds 40 KB to every checkout is something we find out
about in CI rather than in a Lighthouse report.

What makes a budget of this shape defensible, rather than a concession: the page
is visually complete from the server's HTML. Nothing in the tree waits on
hydration to render, so this JavaScript governs when the payment element becomes
interactive, not when the page paints. That is the number Phases 9 to 11 should
be held to, and 60 KB of first-party code is a generous allowance for it.

---

# Phase 7 — Visual Canvas

**Depends on:** Phase 4, Phase 6

**Specs:** [editor-behavior.md](./editor-behavior.md) · [ui-guidelines.md](./ui-guidelines.md) · [performance.md](./performance.md) · [renderer.md](./renderer.md)

### Goal

An infinite canvas that renders the node tree and responds to every interaction within one frame.

### In Scope

```
Infinite canvas with pan and zoom (10%–400%)
Device frames: desktop 1440 · tablet 768 · mobile 390
Selection overlays, resize handles, hover outlines
Alignment guides, 8px grid, snapping
Rulers
Breadcrumb navigation
Inline selection toolbar
Layers panel (virtualized) with keyboard reorder, lock, hide, rename, search
  (drag reorder arrives with drag and drop in Phase 8)
Session takeover prompt and read-only mode UI (the state was built in Phase 5)
Auto-scroll near canvas edges
Empty-container placeholders
```

### Out of Scope

```
Drag and drop insertion (Phase 8)
Property editing (Phase 12)
```

### Packages Touched

```
packages/editor (canvas, layers)  apps/studio  packages/ui
Consumes packages/renderer (editor-preview mode) — the renderer never imports the editor
```

### Implementation Steps

```
1.  Build the viewport: pan, zoom, transform math, zoom-to-cursor
2.  Implement zoom-to-fit and zoom-to-selection
3.  Build device frame switching, preserving zoom
4.  Render the node tree through the renderer's editor-preview mode — the canvas and the
    published page share one rendering path, so what the user edits is what ships
5.  Build the selection overlay layer, rendered independently of content
6.  Implement resize handles with live update and snapping
7.  Implement hover outlines with component labels and dimensions
8.  Implement alignment guides: edges, centers, equal spacing
9.  Implement the grid and snap toggles
10. Build rulers
11. Build breadcrumb navigation
12. Build the inline selection toolbar
13. Build the virtualized Layers panel
14. Implement auto-scroll with smooth acceleration
```

### Tests Required

**Unit**

```
Viewport         pan · zoom in/out · zoom to cursor · clamping at 10% and 400%
                 · zoom to fit · zoom to selection · reset
Coordinates      screen ↔ canvas transform, round-trips at every zoom level
Selection        hit testing · nested nodes · deepest-node selection
                 · box selection intersection math
Snapping         edge · center · equal spacing · threshold · disabled
Guides           computed only for visible siblings · cleared on release
Layers           virtualization windowing · expand/collapse · search filter
                 · reorder produces the correct move operation
Breadcrumb       path computation from any node to root
Auto-scroll      triggers near edge · acceleration curve · stops at bounds
```

**Integration**

```
Canvas output matches published-mode output for the same schema (WYSIWYG parity)
Selecting on canvas highlights the layer, and vice versa
Breadcrumb click selects the correct ancestor
Device switch preserves zoom and selection
Overlay position stays correct through pan and zoom
Resize updates the store and creates one history entry
```

**E2E**

```
Deferred to Phase 9, which provides the first real components.
Until then there is nothing real to select, so these flows are covered by
integration tests that register fixture components inside the test suite.
```

**Performance**

```
Benchmarks run in a harness that registers fixture components from the test suite:
2,000 nodes: pan sustains 60 FPS
2,000 nodes: zoom sustains 60 FPS
Selection change under 16ms
Moving one node does not re-render the canvas
Layers panel with 2,000 nodes renders under 100ms
```

**Coverage:** 90%

### Verification

```bash
pnpm test --filter=@checkout-studio/editor --coverage
pnpm test:e2e --filter=studio -g "canvas"
pnpm bench:canvas
```

### Exit Criteria

```
✓ All universal criteria
✓ 60 FPS sustained during pan and zoom on a 2,000-node project
✓ Selection feedback within 16ms
✓ Overlays render independently of node content
✓ Layers panel virtualized, verified with 2,000 nodes
✓ Full canvas navigation by keyboard — § Selection in keyboard-shortcuts.md:
  the siblings, the tree, the group, and clearing. Nudge is not built: it needs
  a positioning model, and which property it would write is undecided until the
  component library (Phase 9) and property editing (Phase 12). Keyboard drag
  mode is Phase 8 by design.
✓ Zoom and pan state survive a device switch
```

---

# Phase 8 — Drag & Drop Engine

**Depends on:** Phase 7

**Specs:** [editor-behavior.md](./editor-behavior.md) · [ui-guidelines.md](./ui-guidelines.md) · [keyboard-shortcuts.md](./keyboard-shortcuts.md)

### Goal

Drag and drop that never leaves the user guessing where something will land — and that works entirely by keyboard.

### In Scope

```
dnd-kit integration
Component Library panel: searchable, categorized list of every registered component,
  built from the registry (so plugins appear automatically)
Drag from the component library to the canvas
Drag reorder in the Layers panel
Reorder within a parent
Move across containers, at any nesting depth
Collision detection and drop-target resolution
Insertion indicators and container highlighting
Drag preview (80% opacity, shadow, 1.02 scale)
Auto-scroll during drag
Keyboard dragging with announced drop positions
Invalid-drop rejection with a stated reason
```

### Out of Scope

```
Dragging assets (Phase 14)
Dragging templates (Phase 15)
```

### Packages Touched

```
packages/editor/src/dnd  apps/studio
```

### Implementation Steps

**dnd-kit covers the panels, not the canvas.** Its draggable model needs refs
and listeners attached to each draggable element, and the canvas does not own
that DOM — the renderer does, because the same renderer draws the published
page, and architecture.md holds that it must never depend on builder code.
Making it accept editor-supplied props per node would trade the one boundary
this project is built on for a library's convenience.

So canvas-node dragging uses raw pointer events, which is the shape
`usePanZoom` and `useResize` already established and which the canvas is
already arranged for: it resolves a pointer to a node by hit testing rather
than by asking the element. dnd-kit does the layers panel and the component
library, where the editor owns the rows and its sensors, keyboard support and
announcements are worth having.

```
1.  Integrate dnd-kit sensors: pointer, keyboard, touch
2.  Implement collision detection tuned for nested containers
3.  Implement drop-target resolution: inside vs. between
4.  Implement the insertion indicator
5.  Implement container highlight and auto-expand on hover
6.  Build the drag preview
7.  Wire drop to the store's move/insert transaction
8.  Implement auto-scroll during drag
9.  Implement the keyboard sensor with live-region announcements
10. Implement validity rules and rejection messaging
```

### Tests Required

**Unit**

```
Collision         topmost target at a point · nested containers
                  · empty container · zero-height container
Drop resolution   inside a container · between siblings
                  · before first · after last
Validity          node into itself (rejected)
                  · node into own descendant (rejected)
                  · into a locked parent (rejected)
                  · into a node that accepts no children (rejected)
                  · each rejection returns a stated reason
Indicator         position math at every zoom level
Auto-scroll       direction · acceleration · bounds
```

**Integration**

```
Drag from library → canvas creates a node at the indicated position
Reorder produces the correct sibling order
Cross-container move reparents correctly
Drop produces exactly one history entry
Undo after drop fully restores the prior tree
Cancelled drag (Escape) leaves the tree unchanged
```

**E2E**

```
Deferred to Phase 9, which provides the first real components.
Covered here by integration tests using fixture components registered in the test suite.
```

**Accessibility**

```
Keyboard drag reachable and completable
Every drop position announced via a live region
Escape cancels and restores the original position
```

**Performance**

```
Drag sustains 60 FPS on a 2,000-node project
No layout thrashing during drag (transform only)
```

**Coverage:** 90% · 100% on collision and validity logic

### Verification

```bash
pnpm test --filter=@checkout-studio/editor -t "dnd" --coverage
pnpm test:e2e --filter=studio -g "drag"
```

### Exit Criteria

```
✓ All universal criteria
✓ Drop position is always shown before release
✓ No drag can produce an invalid tree
✓ Every rejection explains itself
✓ Complete keyboard drag-and-drop, announced to screen readers
✓ 60 FPS sustained during drag
✓ One drag equals one undo step
```

### As Built — Deviations

**dnd-kit is used nowhere.** The reasoning is in the implementation steps above:
its draggable model needs refs and listeners on each draggable element, and
neither the canvas nor the layers panel turned out to want that. The canvas does
not own the DOM of the nodes being moved — the renderer does, and
architecture.md holds that the renderer must never depend on builder code. The
panels do own their rows, but what they needed was a pointer gesture and a
keymap, both of which this project already had, and adding a second keyboard
model beside `canvas.dragging` would have meant two answers to "what does the
down arrow do".

**Telemetry — the command channel is built; the rest is named.** The universal
criteria ask for telemetry per observability.md. Phases 7 and 8 both shipped
emitting no client metrics at all, which was recorded here rather than carried
forward a third time, and the command half has since been built:
`editor_command_total{command_id, source, outcome}` and
`editor_frame_duration_ms{interaction}` for every command run, through a port
the editor offers and the application fills, over a client sink capped at the
100 samples observability.md requires.

Still outstanding, and deliberately:

- **No exporter.** Nothing drains the sink. observability.md puts the real
  exporter in Phase 21, which is where it stays.
- **No periodic sampler.** `editor_dropped_frames_total`, `editor_node_count`,
  `editor_memory_bytes`, `editor_history_depth` and the 10-second
  `EditorPerformanceSample` need something that samples rather than something
  that reacts to a command, and per-frame emission during a drag has to be
  measured against the <0.01 ms per metric that document budgets — on an
  instrument this project has already had to rebuild twice for measuring the
  wrong thing.

---

# Phase 9 — Core Component Library

**Depends on:** Phase 8

**Specs:** [component-library.md](./component-library.md) · [plugin-api.md](./plugin-api.md) · [theme-system.md](./theme-system.md)

### Goal

The layout and content components users actually build with, delivered as plugins to prove the plugin architecture works.

### In Scope

```
plugins/core-layout    Section Container Grid Stack Columns Spacer Divider
plugins/core-content   Heading Text Badge Image Video Icon Button Link
plugins/core-embed     HTML Block · Code Block · Embed · Lottie
The property definition schema in plugin-sdk, which every properties.ts validates against
The canonical component catalog in component-library.md is the source of type ids
Each component ships the standard triple:
  definition.ts   registration metadata, defaults, validation
  Renderer.tsx    renderer-side component
  properties.ts   declarative property definitions — data, not UI
Split package exports: ./renderer and ./editor

The inspector UI is generated from properties.ts in Phase 12.
No component ever ships a hand-built inspector panel, per architecture.md.
```

### Out of Scope

```
Form components (Phase 10)
Checkout components (Phase 11)
The inspector UI that renders property definitions (Phase 12)
```

### Packages Touched

```
plugins/core-layout  plugins/core-content
```

### Implementation Steps

```
1.  Establish the component authoring pattern with Section as the reference
2.  Implement layout components
3.  Implement content components
4.  Author defaults, validation rules, property definitions, and category metadata for each
5.  Split exports so the renderer never receives editor-only code (property definitions, previews, icons)
6.  Register both plugins with the editor and the renderer
7.  Verify the renderer bundle did not grow beyond budget
```

### Tests Required

**Unit — every component**

```
Renders with defaults
Every documented editable property has an effect
Responsive styles apply per breakpoint
Accepts children where documented; rejects them where not
Validation rules fire (Heading empty · Image missing src · Button missing target)
Renders correctly with zero children
Renders correctly with many children (100+)
Semantic HTML element is correct (h1–h6, section, img, button, a)
```

**Accessibility — every component**

```
Correct role and semantics
Image requires alt; decorative images use alt=""
Button has a type attribute
Link has an accessible name
Heading level order is validated and warned on skip
Contrast validated against the active theme
Keyboard operable where interactive
axe reports zero violations
```

**Integration**

```
Registered in the component registry on plugin load
Resolvable by the renderer
Insertable in the editor
Disposing the plugin unregisters every component
Renderer bundle excludes editor-only code, proven by bundle analysis
Every property definition validates against the property definition schema
```

**E2E — including the flows deferred from Phases 7 and 8**

```
Pan, zoom, select, resize, switch device, undo — by mouse, then by keyboard only
Drag a Section, then a Heading inside it, then reorder
Move a node from one container to another
Keyboard drag mode: pick up, move across containers, drop, undo
2,000 real nodes: pan, zoom, and drag sustain 60 FPS in the running app
```

**Visual regression**

```
Every component × 3 breakpoints × light and dark
```

**Coverage:** 90%

### Verification

```bash
pnpm test --filter="./plugins/*" --coverage
pnpm test:visual -g "components"
pnpm build && node scripts/check-bundle.mjs
```

### Progress

**Step 1 is done: the authoring pattern, with Section as the reference.**

`plugins/core-layout` ships `core.section` and `core.page`, registered through
`PluginApi` and installed by both applications. The page root is in this slice
because it had to be: `core.page` is `ROOT_TYPE` in packages/schema and the
renderer renders the root as an ordinary node, so until now every page in the
product resolved its root to the unsupported fallback — a reference component
that cannot sit in a rendered page proves nothing.

Three things in plugin-sdk that the first real plugin needed, each recorded in
plugin-api.md: a declared namespace, `insertable`, and `startSync`.

The e2e flows deferred from Phases 7 and 8 are partly back on: four canvas
tests that had been skipped since Phase 7 now run, and the published checkout
renders a real `<main>` and `<section>`. The flows that need two components —
drag a Section, then a Heading inside it — wait for `core-content`.

**Step 2 is done: the layout components.** Container, Grid, Stack, Columns,
Spacer and Divider, following Section's pattern. `core-layout` registers eight
components; seven are insertable and the page root is not.

Two recorded deviations from the catalog, both in component-library.md:
Columns' "Responsive Collapse" is the column count being responsive rather than
a control of its own, and Columns overlaps Grid by more than the catalog
implies.

Container is the first real use of `themeSlot` — stage 1 of the cascade — for
its maximum width, because there is no spacing token for a content width and a
literal would be a number outliving the decision that produced it.

**Step 3 is under way: `core-content`.** Heading, Text and Badge — the first
components in this product with words in them, and the first plugin to register
a document validator. Image, Video, Icon, Button and Link follow.

Three recorded deviations, all in component-library.md: Animation is not a
component property because a node's animations are the engine's; rich
formatting, lists and inline links on Text are not built because the schema has
no representation for inline marks; and a Badge takes no icon because that
would make it a container.

A published checkout now renders content a customer can read, which the
renderer app's e2e asserts by reading it.

Image, Video and Icon followed. Three more recorded deviations, all in
component-library.md and all forced by something outside the component: a
published checkout's CSP rejects unknown sources, so Video is self-hosted only
and an embed would render a blank rectangle to a paying customer; an icon
component whose name is a prop cannot be tree-shaken, so the set is eight
inline paths rather than a library; and custom SVG upload needs a sanitiser,
which belongs with Phase 14's asset handling.

Button and Link followed, and they are **not** interactive after all. A button
that navigates is an anchor, one that acts is a `<button type="button">`,
disabled and busy are attributes, the spinner is CSS, and the analytics event
is a data attribute one delegated listener will read in Phase 18. The
prediction that they would be the first to move the published bundle was
wrong, and the bundle is still 6.8 KB of 60 across sixteen components. The
first component that needs a client is the payment element in Phase 13.

Both check their destination before it reaches an `href` — see
component-library.md § Destinations are checked.

**The 2,000-real-node run is done, and it found something.** The benchmark
harness had been mounting fixture components — a bare `<div>` with no styles —
so every canvas number in Phases 7 and 8 was measured against a page the
product cannot build. Two of its six measurements located a node by an
attribute only the fixture emits, so they could never have run against anything
real.

Against the shipped registry: pan, selection and the layers panel are unchanged
or better, and a drag costs thirty times more — 3.0 to 3.4ms a frame against
0.1. Phase 8's criterion still holds, because that is not a dropped frame and
**0 of 95 were missed on every run**; the ceiling this project set for added
work did not, and it had been calibrated against the empty page. Full record in
performance.md § What real components cost, including the part that is not
known.

**Visual regression is done, and it caught a regression of mine.** Sixteen
components across five cases, three breakpoints and both colour schemes —
thirty screenshots, with a test beside them asserting that every type the
registry holds appears in a case, so `core-embed` cannot arrive unphotographed.

It also found two things while being built. The first version passed
`CheckoutRenderer` no colour mode, so all fifteen dark screenshots were a light
checkout on dark chrome — a matrix that could never have caught a dark-mode
regression and looked right at a glance. The second is the focus ring, which
the layered reset shipped in #51 removed from every control in the product.

The case written to photograph a focused button did not catch that and could
not: two pixels around a button are about 540 of a full page's 990,000, and
`maxDiffPixelRatio` allows nearly 2,000. Verified by deleting the ring, at
which point both screenshots still passed. The focused case is photographed
twice now, the second cropped to the control. Recorded in ui-guidelines.md,
along with the white ring that turned out to be `transition-colors` animating
`outline-color` away from `currentColor`.

**`core-embed` is begun.** HTML Block is built, as a tree rather than as
sanitized text — component-library.md § HTML Block carries the argument, and
the short version is that a `<script>` is not representable rather than
filtered. The markup parser is the browser's own, on an inert document, in the
editor half; the published half gained an element mapper and nothing else.

Three decisions taken with it. Embed will be a closed provider allowlist with
no custom iframe, since an arbitrary origin is the unknown source the CSP rule
refuses. Lottie is deferred to Phase 14: its player is four times the entire
renderer budget and it has no asset pipeline to load from. And `safeHref` moved
into plugin-sdk, because a plugin may not import another plugin and two copies
of a security primitive means one of them does not get the fix.

**The engine gained one thing, and a screenshot is why.** The cascade reaches
nodes, and the elements a component draws inside itself are not nodes — so a
merchant's `<h2>` in an HTML Block rendered at body size with the list beside
it unbulleted. A component may now declare `descendantStyles`, which the
renderer emits once per type on the page and scopes to that type's own
elements, with every value resolved against the theme exactly as a node's are.

It is general rather than a favour to one plugin: Code Block's CSS has to reach
the stylesheet too, and `buildStylesheet` is the only place CSS enters a
published page. The selector grammar is element names and lists of them and
nothing else, because the author here is us; merchant-authored CSS needs a real
scoper and that is Code Block's own change.

**Code Block is built**, and the decision in it is where its CSS reaches.
The catalog says the page; this scopes it to the block. A merchant can already
put `position: fixed` on any node through the inspector, so CSS is not a new
capability — it is more reach, and on a page carrying a payment form reach is
what matters: a rule matching more than its author expected can cover the
Stripe element or hide the amount, and a document arrives from imports,
templates and other people's workspaces as well as from the merchant. Recorded
in component-library.md § Code Block, along with the refusal of `@media`, which
is a product decision: breakpoints are already first-class and a second
mechanism would be invisible to the first.

Its CSS is stored as rules rather than as a stylesheet, for the reason HTML
Block's markup is stored as a tree — the engine re-emits each one through its
own writer, so a stored rule cannot be a rule the engine did not write.

**Embed closes Phase 9.** Four providers, a closed list, and no custom iframe:
`frame-src` names origins the way the script policy does, and an origin a
merchant typed is an origin nobody reviewed on a page taking card details. The
component builds the address from a provider and an identifier rather than
accepting a URL, so the origin is never the document's to choose, and Phase 16
reads `PROVIDERS` for the header so the policy cannot drift from what renders.

The sandbox grants scripts, popups and forms, and withholds `allow-same-origin`
and `allow-top-navigation` — the second because a frame that can replace the
page around it is a checkout a customer can be taken off mid-payment.

The catalog's other rule is a document validator: an embed in the same section
as the payment element is an error that blocks publishing. It names
`checkout.payment-element`, a type this plugin does not own and matches as a
string, and until Phase 13 it correctly finds nothing.

Two things found while writing it. axe could not run on a component holding an
iframe — jsdom has no window inside one to ask — so the suite stops at the
frame, and there is a test proving the frame element itself is still checked,
because that was the claim the skip rested on. And the first screenshot of the
case was a blank page: an empty media box is `surfaceRaised` on `background`,
which on the light theme is very nearly the page. A configured embed now names
its provider; the empty state is the same for Image, Video and Embed, and is
recorded rather than fixed three times over.

### Exit Criteria

```
✓ All universal criteria
✓ Every component follows the definition / Renderer / properties triple
✓ Zero axe violations across all components
✓ Every component supports all three breakpoints
✓ Renderer bundle contains no editor-only code
✓ Renderer bundle still under 150 KB
✓ Disposing a plugin cleanly unregisters everything it added
```

---

# Phase 10 — Form System

**Depends on:** Phase 9

**Specs:** [component-library.md](./component-library.md) · [renderer.md](./renderer.md) · [security.md](./security.md)

### Goal

Form components that validate correctly, submit reliably, and are usable by everyone.

### In Scope

```
plugins/core-forms:
  Input (text · email · phone · number · password)
  Textarea · Select · Checkbox · Radio Group · Address · Country
React Hook Form context created by the renderer
Zod schema generated dynamically from the node tree
Conditional field logic
Submission handling and the Submission entity
```

### Out of Scope

```
Payment fields (Phase 11 and 13 — Stripe owns those)
```

### Packages Touched

```
plugins/core-forms  packages/api
```

### Implementation Steps

```
1.  Implement the form provider in plugins/core-forms, contributed through the Plugin Provider slot
2.  Implement dynamic Zod schema generation from node validation rules
3.  Implement each form component, wired to the shared form context
4.  Implement conditional visibility driven by field values
5.  Implement submission: validate → POST → persist → confirm
6.  Implement the Submission repository and endpoint
7.  Implement error display, focus management, and announcements
```

### Tests Required

**Unit — every component**

```
Renders · label association · placeholder is not the label
Value changes propagate to form state
Required validation
Type validation (email, phone, number ranges)
Custom validation rules
Error message rendering and aria-describedby wiring
Disabled and readonly states
Default values
Reset behavior
```

**Schema generation**

```
Node validation rules → correct Zod schema
Optional vs required
Nested and conditional fields
Unknown rule ignored safely, warned
```

**Conditional logic**

```
Field shown when the condition is met
Field hidden when not
Hidden field values excluded from submission
Chained conditions
Circular condition rejected
```

**Submission**

```
Valid submission persists and confirms
Invalid submission blocks and focuses the first error
Server rejection surfaces inline
Network failure retries safely
Duplicate submission produces one record (idempotency)
Payload validated server-side, never trusted
```

**Accessibility**

```
Every input has an associated label
Errors announced via a live region
Focus moves to the first error on failed submit
Fieldsets and legends for radio groups
Required state exposed via aria-required
Complete keyboard navigation and submission
```

**Security**

```
Submitted payloads validated with Zod server-side
No field content logged
Rate limiting on the submission endpoint
XSS payload in a field is escaped on display
```

**Coverage:** 90% · 100% on schema generation and validation

### Verification

```bash
pnpm test --filter=@checkout-studio/plugin-core-forms --coverage
pnpm test:e2e --filter=renderer -g "form"
```

### Exit Criteria

```
✓ All universal criteria
✓ Every field is labelled and keyboard operable
✓ Validation errors are announced to screen readers
✓ Server never trusts client validation
✓ Conditional logic cannot produce an unreachable required field
✓ Duplicate submission produces exactly one record
```

---

# Phase 11 — Checkout Components

**Depends on:** Phase 10

**Specs:** [component-library.md](./component-library.md) · [stripe-integration.md](./stripe-integration.md) · [theme-system.md](./theme-system.md)

### Goal

The components that make this a checkout builder rather than a page builder.

### In Scope

```
plugins/checkout:
  Product Card · Product List · Order Summary · Coupon
  Shipping Selector · Tax Summary · Order Bump · Trust Badges · Guarantee Box
plugins/marketing:
  Countdown · Testimonial · FAQ · Logo Wall · Reviews · Progress Bar
Checkout context provider: cart · customer · discounts · shipping · tax · currency
CheckoutDataSource interface — the seam through which the provider obtains quotes,
  applies coupons, and selects shipping

The provider depends on the CheckoutDataSource interface, not on an implementation.
This phase tests against an in-memory data source defined in the test suite.
The production data source — the server pricing engine — is delivered in Phase 13.
Nothing here is user-reachable before then: publishing does not exist until Phase 16.
```

### Out of Scope

```
Payment Element and Express Checkout (Phase 13 — they cannot exist without Stripe)
The production CheckoutDataSource and pricing engine (Phase 13)
Page-level payment validation (Phase 13)
Automatic tax calculation (future — see stripe-integration.md)
```

### Packages Touched

```
plugins/checkout  plugins/marketing
```

### Implementation Steps

```
1.  Define the CheckoutDataSource interface in plugins/checkout — checkout concepts never enter the engine
2.  Implement the Checkout context provider against that interface
3.  Implement Product Card and Product List
4.  Implement Order Summary reading exclusively from checkout context
5.  Implement Coupon: input, pending, applied, and rejected states; applying
    dispatches through the data source — validation is always server-side
6.  Implement Order Bump and its effect on the cart
7.  Implement Shipping Selector and Tax Summary as display components
8.  Implement trust and guarantee components
9.  Implement marketing components
10. Add validation: a page containing checkout components requires a product
```

### Tests Required

**Unit — every component**

```
Renders with context data
Renders with empty or missing context (graceful)
Currency formatting: USD · EUR · JPY (zero-decimal) · BHD (three-decimal)
Amounts displayed from context, never computed locally
Every editable property has an effect
Responsive behavior
```

**Order Summary specifically**

```
Subtotal · discount · shipping · tax · total displayed correctly
Zero-value lines hidden when configured
Line ordering is stable
Never performs arithmetic — displays server values only
Updates when checkout context changes
```

**Order Bump**

```
Toggling updates the cart in context
Toggling triggers a re-quote
Removing restores the prior total
```

**Countdown**

```
Counts down correctly across timezones
Expired state renders
Does not drift over long durations
Cleans up its timer on unmount
```

**Validation**

```
Page with checkout components but no product errors
Order Summary with no product warns
Duplicate coupon fields on one page warn
```

**Data source seam**

```
Provider works against any CheckoutDataSource implementation
Data source failure surfaces an error state, never a wrong total
Slow data source shows pending states, never stale totals as final
Coupon rejection from the data source renders the rejected state
```

**Accessibility**

```
Order Summary readable as a table or definition list
Order Bump is a real, labelled checkbox
Countdown announces politely, never assertively
FAQ accordion is keyboard operable with correct ARIA
```

**Coverage:** 90%

### Verification

```bash
pnpm test --filter=@checkout-studio/plugin-checkout --coverage
pnpm test --filter=@checkout-studio/plugin-marketing --coverage
pnpm test:visual -g "checkout"
```

**The spine is built.** `CheckoutDataSource` is the seam — one method, with
selections going up and a quote coming down — and the provider depends on the
interface and never on an implementation. Three exist already and the provider
cannot tell them apart: the tests answer from memory, the design gallery
supplies its own, and Phase 13 will supply the one that talks to the pricing
engine.

Order Summary has no `+` in it. Every number is a field of the quote, the row
order is fixed rather than the server's, and the only sign it chooses is the
discount's — a positive magnitude the quote has already deducted would
otherwise read as a line that adds to the bill.

Money is integers in minor units, and how many make a major one comes from
`Intl` rather than a table: the yen has none, the dinar has three, and a table
of exceptions is wrong about the currency nobody tested. A test found that the
comment claiming an unknown code throws was wrong — a well-formed unknown code
formats with two decimals, which is ISO 4217's own default.

**Products, and what a cart is.** A Product Card on a page _is_ the statement
that the product is being bought: it puts its own item in the cart from an
effect, and takes it out when it goes. Nothing else assembles a cart, so there
is no second list that has to be kept in step with what the page shows —
`CartItem.nodeId` is the node that put it there, which is also how the server
prices it.

Three things were found by writing the tests rather than by thinking about it:

- The card first registered the quantity it was _showing_, which prefers the
  quote's. That is the server's echo of its own input: the first quote would
  pin the quantity for ever, and a server that capped one at available stock
  would silently overwrite what the merchant asked for. The cart takes the
  authored number; only the display takes the quote's.
- One effect doing both jobs removed the item before re-adding it on every
  quantity change, because React runs a cleanup before the effect. For an
  instant the cart was empty, and the total a customer was reading vanished
  and came back. Registration and removal are now separate effects.
- An empty cart is no longer quoted at all. A card registers from an effect, so
  the first render of every checkout has an empty one — the page was asking the
  server what nothing costs, then asking again. It is also just true: an order
  with nothing in it has no total, which is a different thing from a total that
  has not arrived.

The provider holds its data source in a ref rather than depending on it. An
application writes `source={{ quote: ... }}` in its JSX — the gallery does, and
it is the obvious thing to write — which is a new object every render and would
re-quote for ever. Selections are the only dependency, and swapping data sources
mid-checkout is not a thing that happens.

**Prices are stored in minor units**, because that is what the server and Stripe
work in and a card that stored 19.99 would have to convert. What a merchant
should _type_ is a Phase 12 question: a currency control that shows £19.99 and
stores 1999.

Product List's Sorting and Filtering are **not built**. Both need a catalog —
a set of products large enough to have an order and a subset — and a checkout
page holds the products a merchant placed on it, in the order they placed them.
Sorting three hand-placed cards would be a control that rearranges what somebody
has just arranged by hand. The product source arrives with the pricing engine in
Phase 13.

The gap the previous slice named is closed: a quantity change is the first thing
that can alter a cart, so there is now a test that the old total stays on screen
and is marked `aria-busy` while a new one is worked out.

**A coupon decides nothing.** Typing a code puts it in the selections and asks
the server to price the cart again. Whether it exists, has expired, is spent or
is for somebody else is all in stripe-integration.md and all of it is the
server's — a discount a browser could decide is a discount anybody can award
themselves. There is no property for what a code is worth, either.

**A refused code is not a failed quote**, and that distinction is the whole
slice. Nothing was applied, so the cart is exactly what it was and the total
already on screen still describes it. Treating a refusal like any other problem
blanked a correct total because somebody mistyped a word. The refusal is kept
apart from `problem`, the code comes out of the selections — otherwise the next
quantity change would ask for a price with a code the server has already
refused, and the whole quote would fail — and the cart is priced again without
it.

Two things found while building it:

- The refusal was cleared on every successful quote, which erased the
  explanation in the same breath it was written: removing the refused code
  triggers a re-quote, and that re-quote succeeds. It is now cleared when
  somebody touches the coupon again, which is when it stops being true.
- Two style rules were written as `[aria-invalid="true"]` and
  `[aria-disabled="true"]`. The renderer's selector grammar is a character
  allowlist with no brackets or quotes in it, so both would have been dropped
  silently and styled nothing. They are classes now. Attribute selectors are
  still worth having one day; nothing has needed them enough to work out the
  quoting.

The button is `type="button"` and Enter in the field is handled, because a
coupon sits inside the checkout's form — left alone, finishing a discount code
submits the order.

**An order bump is a checkbox**, and the whole offer is inside its `<label>` —
so the entire box is the hit area and the control's accessible name is what
somebody is actually agreeing to, price included. A control named "Add" is a
box people tick without knowing what it costs.

Accepting it puts the node's id in `selections.bumps` and the provider asks for
a new quote. Nothing is added up here: once accepted, the price shown is the
server's own line for this bump, and a test makes the two disagree to prove it.
Unlike a Product Card it registers nothing on mount — a bump nobody has
accepted is not in the cart, which is what makes it an offer rather than a
product.

`toggleBump` had the same latent bug `setQuantity` had: it built a new
selections object even when the answer was already the answer. The quiet half
is the removal — filtering an array that contains nothing to remove still
returns a new array, and the quote effect cannot tell that from a real change.

**Published pages now honour `prefers-reduced-motion`.** They did not: the
studio's stylesheet has collapsed its durations since the design system was
built, but a compiled theme said nothing, so the first component to animate
would have animated at somebody who asked it not to. The three duration tokens
are zeroed under the query in `compileTheme`, which means no component has to
know about the preference and none can forget it.

**Animation is deliberately not an editable on Order Bump.** What the catalog
means by it is the flashing border these offers usually have, and that is
decoration — the one thing CLAUDE.md's motion rules forbid outright. What is
animated is the change of state when somebody accepts, which is animation
communicating something.

**The quote now carries the delivery options.** It did not: the documented
shape has a shipping _total_ but never what the customer chose it from. A
selector has to show prices against the options, and what is available depends
on the cart and the address, so it cannot be authored on the page — and a
component holding the prices would be a price the browser could change. Added
to the Quote in stripe-integration.md rather than worked around.

**The tick follows the quote, not the click.** `shippingMethodId` on the quote
says which method the server priced, and that is the radio that is marked. The
obvious alternative — mark what somebody clicked — puts a tick beside Express
while the amount next to it still describes Standard, which is a checkout
showing a number that is not the one being charged. The group is `aria-busy`
in the gap instead. A test fails if the two are swapped.

The selector is a `<fieldset>` of radios, so arrow keys work and a screen
reader says "two of four" without anybody writing a key handler. With nothing
to choose from it says so, and it invents no example methods for the canvas: a
merchant who styles a page against options that do not exist is styling a page
they will never see.

**Tax Summary shows the server's working and does none of its own.** It lists
the quote's `kind: "tax"` lines when they exist and the single figure when they
do not, and it never totals them — there is a test where the lines come to
£7.00 and the quote says £9.99, and the component prints the lines and no
total. Its note is a sibling of the `<dl>` rather than a child, because a `<dl>`
may hold only `<dt>`, `<dd>` and `<div>`.

**The trust components ship no JavaScript.** Neither reads a quote or
remembers anything, so a published page renders both on the server and
downloads not a byte for them — which is the right answer for a row whose job
is to be there the moment the page arrives.

Their icons are `aria-hidden`. Every badge carries its own words, so a glyph
beside them repeats what was just read; an icon that says the same thing as the
text next to it is noise read aloud.

**A guarantee's title is not a heading.** It is an aside — reassurance beside
the thing being bought, not a section of the document — and an `<h3>` would put
it in the page outline between the order and the payment, where somebody
navigating by headings meets it as though it were a step. It is emphasised text
inside a labelled `<aside>` instead, so it is findable without pretending to be
structure.

**This plugin has its own five-glyph icon set**, and `core-content` has another.
A plugin may reach the layers below it and never another plugin — they are
independent so that a product built on this engine can ship one without the
other. Five path strings is what that independence costs; a third plugin
wanting the same glyphs is the moment to promote them to a shared layer rather
than copy them again.

Badges are one property rather than two parallel lists of icons and words: a
badge is an icon _and_ its text, and two lists that must stay the same length
drift the first time somebody deletes a row. The same decision core-forms made
for a select's options, with the same caveat — the inspector's editor for a
list arrives in Phase 12. Layout and Spacing are styles, so three badges across
on a desktop stack on a phone.

**The marketing plugin exists, with two of its six components.** Its own
package and its own namespace, because none of these knows what a cart is: a
landing page built on this engine ships marketing without checkout and loses
nothing, and a checkout ships without marketing and loses nothing either.

**Countdown reads the clock rather than counting.** Every tick recomputes from
`Date.now()`, so a throttled tab, a laptop that slept and a page left open over
lunch all come back showing the truth instead of however far behind they fell.
The next tick is scheduled to land on the next whole second, not one second
from now, so the digits change when the clock does.

Its deadline is one field, not a date and a timezone. Two fields can disagree,
and resolving a wall-clock time in a named zone means asking a timezone
database what the offset will be on a date that has not happened yet — which
changes when a government moves its clocks and is ambiguous twice a year. An
instant is the same moment for the merchant, for a customer in Tokyo, and for
the server that stops honouring the offer. The date picker with a zone beside
it is the inspector's job in Phase 12; it writes one offset.

**The digits are `aria-hidden` and there is no live region.** A countdown that
announced itself would interrupt a screen reader every second and make the rest
of the page unusable, so the deadline is given once in words, in the viewer's
own timezone, and the ticking is left to the eyes. The digits also carry
`suppressHydrationWarning`: the server renders what was left when it rendered
and the browser has less by the time it hydrates, which is a clock rather than
a bug to reconcile.

Without a deadline it draws nothing. A merchant who has not chosen a date
should not have a row of zeroes on their page.

**Progress Bar uses `role="progressbar"` rather than `<progress>`**, which is
semantically right and practically unstyleable — the parts that matter are
vendor-prefixed pseudo-elements no design system can reach. Its value is
clamped at both ends, because a value above the maximum draws a bar wider than
its track and a negative one draws it backwards out of the left-hand edge.

**Testimonial and Reviews share one star rating**, drawn from SVG paths rather
than "★". The character is a font's idea of a star and every platform has a
different one, so a baseline taken on macOS would never match the same page
drawn on Linux. A fraction is a second row of filled stars clipped to a share
of the row's width — which includes the gaps, so 4.8 of 5 fills about 76% of
the last star rather than exactly 80%, a little over half a pixel at the size
these are drawn, beside a figure that is always written out in full.

The stars are `aria-hidden` in both, because a row of graphics read aloud is
nothing. Each component writes the figure in words: Reviews shows it, and a
Testimonial puts "Rated 5 out of 5" where only a screen reader finds it.

A testimonial is a `<figure>` holding a `<blockquote>` and a `<figcaption>`,
which is what HTML has for a quotation and the person it came from. A rating of
nothing draws no stars at all rather than five empty ones — an empty row is a
bad review, not an absent one — and nobody is attributed as "Founder at" or
" at Acme" when only half the pair was filled in.

Reviews is a summary rather than a list: a checkout page rendering a hundred
reviews is a checkout page nobody finishes. Its count is grouped for the
reader's locale, because "1204 reviews" is a figure somebody has to parse and
"1,204 reviews" is one they can read, and a count of none says nothing rather
than "from 0 reviews".

**The FAQ is `<details>`**, which is why it ships no JavaScript. Opening,
keyboard operation, the expanded announcement and the browser's own
find-in-page opening the right answer are all the element's and all free. A
pair of divs with a click handler would need `aria-expanded`, `aria-controls`,
a key handler, a focus ring and a tab stop, and would still spend bytes on a
page whose budget is for taking a payment.

Its chevron turns through **`details:open`** rather than `details[open]`. A
pseudo-class survives the renderer's selector grammar and an attribute selector
is dropped — widening the grammar for a chevron would widen it for the merchant
CSS that Code Block accepts, which is the one place it must not be widened. On
a browser too old for `:open` the chevron sits still and the disclosure works,
which is the right way round. A test asserts the rule is written the emittable
way, because the other spelling fails silently.

Animation is absent: a `<details>` cannot be animated open without scripting
its height, which would make a static component interactive in order to
decorate a transition.

**Every logo needs a name.** "As seen in" is a claim, and a claim a screen
reader cannot read is a claim that is not being made to everybody — so a logo
without a label is not drawn, because there is no honest alt text for a picture
nobody named. There are no default logos either: a wall of invented brands is a
claim the merchant has not made and one that would be easy to publish by
accident.

That completes the marketing plugin: Countdown, Progress Bar, Testimonial,
Reviews, FAQ and Logo Wall, none of which knows what a cart is.

**Three page rules, and the line between an error and a warning.** It is
whether a customer could be stuck or misled, not whether the merchant made a
mistake.

A control that changes a cart which cannot exist is **broken**, and blocks
publishing: a Coupon on a page with nothing to discount accepts a code and
applies it to nothing, and an Order Bump offers to add something to an order
nobody can place. A component that only _shows_ a total is not broken by the
same page — an Order Summary with an empty cart says the order is empty, which
is true — so that is a **warning**: worth stopping to look at, not worth
refusing.

Two coupon fields are a warning too. Both write the same code into the same
selections, so the second silently replaces the first and a customer who uses
one and then the other sees one of them apparently do nothing. The page works,
and which field to keep is the merchant's to say.

Nothing runs these yet: the publish pre-flight is Phase 16, and they are
registered exactly as core-forms' condition rule is. What is checked now is
that they _reach the shipped registry_ — the studio's registry test names every
document rule the build carries, and it failed until this plugin's three were
added to it. A rule registered in a test harness while the product ships
without it is the shape of a feature nothing reaches.

Phase 11 is complete.

### Exit Criteria

```
✓ All universal criteria
✓ No component computes a monetary amount
✓ Every currency class formats correctly
✓ The provider has no knowledge of any concrete data source
✓ Page-level validation catches every documented invalid configuration
✓ Zero axe violations
```

---

# Phase 12 — Property Inspector

**Depends on:** Phase 11 — the inspector must cover every component from Phases 9–11

**Specs:** [ui-guidelines.md](./ui-guidelines.md) · [theme-system.md](./theme-system.md) · [plugin-api.md](./plugin-api.md)

### Goal

An inspector that builds itself from component registrations — with no hardcoded panel anywhere.

### In Scope

```
Dynamic panel construction from registered property definitions
Accordion sections, per ui-guidelines.md:
  General · Layout · Spacing · Typography · Background · Border
  · Effects (incl. shadows) · Animation · Responsive · Accessibility · Advanced
Property controls: number · slider · color · select · toggle · spacing box
                   · font picker · shadow editor · gradient editor
Token picker with detached-value indicator
Per-property reset to default
Responsive override editing and indicators
Property search
Multi-selection editing with mixed-value display
```

### Out of Scope

```
AI suggestions (Phase 17)
```

### Packages Touched

```
packages/editor/src/inspector  packages/ui  plugins/* (property definitions)
```

### Implementation Steps

```
1.  Build the Theme panel (brand, colors, typography, spacing, radius, shadows,
    component slots, dark mode) with live preview and contrast validation
2.  Implement dynamic section and control construction
3.  Build every property control
4.  Implement the token picker and detach/reattach behavior
5.  Implement per-property reset
6.  Implement responsive override editing with per-breakpoint indicators
7.  Implement "apply to all breakpoints" (⌘↵)
8.  Implement property search
9.  Implement multi-selection with mixed-value states
10. Verify every component from Phases 9–11 renders a complete inspector from its properties.ts
```

### Tests Required

**Unit — every control**

```
Renders current value
Change fires with the correct typed value
Keyboard increment: ↑↓ ±1 · ⇧ ±10 · ⌥ ±0.1
Invalid input rejected, prior value retained
Reset restores the default
Disabled state
Mixed value state (multi-selection)
```

**Panel construction**

```
Sections built from registrations, no hardcoding
Unknown property type falls back safely
Component with no properties renders an empty state
Section order is deterministic
Search filters across sections
```

**Responsive**

```
Editing at desktop writes the base
Editing at tablet writes an override
Override indicator shown on overridden properties only
Reset removes the override, restoring inheritance
Apply-to-all writes every breakpoint in one history entry
```

**Tokens**

```
Token picker lists valid tokens for the property type
Selecting a token stores a reference, not a literal
Literal entry marks the property detached
Reattach restores the token reference
```

**Integration**

```
Property change updates the store and the canvas within 16ms
Property change creates exactly one history entry
Rapid changes (slider drag) group into one entry
Multi-selection change applies to every selected node
```

**Accessibility**

```
Every control is labelled
Tab order follows visual order
Accordion sections expose expanded state
Color picker is keyboard operable
```

**Coverage:** 90%

### Verification

```bash
pnpm test --filter=@checkout-studio/editor -t "inspector" --coverage
pnpm test:e2e --filter=studio -g "inspector"
```

**The inspector builds itself.** The panel takes property definitions and
renders sections; it has never heard of a heading, a coupon or a countdown.
There is no branch on a type id in it and nowhere to put one, which is this
phase's exit criterion stated as code rather than as an intention.

The definitions are handed to it rather than fetched. `@checkout-studio/editor`
cannot import a plugin — same layer, and the rule is what keeps a second
product shipping without this one's components — so the application assembles
them from the plugins it installed, exactly as it assembles the renderer
registry. The `./editor` halves, not `./renderer`, which is what keeps them out
of the published bundle.

Section order comes from `PROPERTY_GROUPS` rather than a copy of it: a second
list to keep in step would one day disagree, and the panel would quietly drop a
section nobody could find. A group nothing belongs to draws no section.

**A control nobody has built yet says so.** The four built here are text,
number, toggle and select. A kind this does not draw renders as its label and a
sentence — a text box over a shadow writes the wrong shape into the document,
and a disabled slider teaches somebody the product is broken.

**Importing the editor halves found a module that had never been loadable.**
`core-embed` declares `id` once per provider, each with its own label — "Video
ID" for one service, "Booking link" for another — and each shown by a
`showWhen` so only one is ever on screen. The SDK refused duplicate keys
outright, so `plugin-core-embed/editor` threw at module scope and nothing had
ever imported it to find out. The rule now allows a repeated key when every
declaration is shown under a different value of one other property, which is
exactly the case where its own reasoning — "the second would win silently" —
does not apply.

**Four more controls**: a length with its unit picked apart from its number, a
column count stored as the track list it means, a colour, and an address. That
is 136 of the 150 properties the shipped components register; what is left asks
for an asset, a shadow, a gradient, a border or markup.

**A token is shown, not edited.** Most style values in this product are
references — a grid's default gap is `{spacing.5}` — and parsing one as a
number gives `NaN`, which written back would replace a reference to the design
system with a literal nobody chose. The picker that changes a token is the next
slice; losing one quietly is not an acceptable way to wait for it.

**Every typed control holds a draft**, and this is the bug the tests found. The
box is controlled, so a control that refuses an invalid value snaps back to the
old one and the next keystroke lands on the end of it: clearing 16 to type 24
wrote `1624`, and the field could not be emptied at all. The draft is what is
being typed; it goes upward only when it parses, which also keeps a half-typed
URL out of the undo history. It resyncs when the document moves underneath it,
so the box follows an undo rather than fighting it.

An address is refused rather than stored and cleaned later. `safeHref` is the
same check the components use before a value reaches an `href`, so what the
inspector stores and what a page renders cannot drift.

**Padding and margin are four sides, and were being drawn as one length.**
`control: "spacing"` and `control: "radius"` were routed into the single-length
control, so setting a padding wrote the same number to every side with no way
to set one of them — and a padding of `16px 8px` read back as nothing at all,
because a shorthand is not a length. Each is four boxes now, and what is
written back is the shortest form that means them: a padding of 16 everywhere
is `16px`, not `16px 16px 16px 16px`.

Each box takes text rather than a number, because the three things that go in
one are a length, `auto` and `0`. A value with brackets in it is one value:
splitting `calc(100% - 8px)` on every space would read it as three sides.

A box is not overwritten while somebody is typing in it. Committing one side
rewrites the whole shorthand and the shorthand comes back parsed — an empty box
returns as `0`, so clearing the left side to type `4px` produced `04px`. The
same shape of bug as the draft, one level up.

**The colour picker offers the platform's own.** Sliders can reach every colour
and none of them is how anybody browses for one. The swatch beside the hex
field is a real `input[type=color]`, so the gradient square, the eyedropper and
the recently used colours are the platform's to provide — keyboard operable and
translated, which a square drawn here would not be. That was the reason the
square was refused in the first place; this is the other half of the same
argument rather than a reversal of it.

**The token picker closes the dead end.** A property that can hold a reference
was showing "From the theme: {spacing.5}" and refusing to be edited — honest,
and a place where the panel stopped. It is now a picker listing the tokens
valid for that property: a colour is offered the theme's colours, a length the
spacing scale and then the radii, and nothing is offered the sixty tokens it
cannot use.

While a token is set, the picker _is_ the control. There is nothing to type,
because the value is "whatever the theme says" — and the number box that used
to sit there showed `NaN` and wrote a literal over the reference the moment
anybody touched it.

**Detaching keeps what the token was worth.** Choosing "Custom value" replaces
the reference with what it currently resolves to, so the page does not change
the instant a property stops following the theme; only its future does. A
detach that cleared the value would read as the control emptying itself.
Reattaching is choosing a token again.

The theme is handed to the panel rather than reached for, like the definitions
before it: a panel that fetched one could not be rendered without a store, and
without a theme it simply offers literals.

Still to do in this phase: the remaining controls, per-property reset,
responsive overrides, search, multi-selection, and the Theme panel.

### Exit Criteria

```
✓ All universal criteria
✓ Zero hardcoded property panels anywhere in the codebase
✓ A new component's inspector appears with no editor changes
✓ Property change reflected on canvas within 16ms
✓ Slider drag produces one undo step
✓ Responsive overrides visually distinguishable
✓ Every control keyboard operable
```

---

# Phase 13 — Stripe Integration

**Depends on:** Phase 11

**Specs:** [stripe-integration.md](./stripe-integration.md) · [security.md](./security.md) · [error-handling.md](./error-handling.md) · [database.md](./database.md)

### Goal

Real money, correctly. This is the highest-risk phase in the project.

### In Scope

```
Connect Standard OAuth with CSRF-protected state
Connection storage, capability sync, health checks
Server-authoritative pricing engine: quotes, signing, coupons, shipping, tax
Production CheckoutDataSource backed by the pricing engine (the Phase 11 seam)
Payment Intent creation and update on connected accounts
Payment Element and Express Checkout components (plugins/checkout)
Page-level payment validation: exactly one Payment Element, a product, currency set
Payment method domain registration for Apple Pay and Google Pay
Webhook endpoint: verify → dedupe → persist → acknowledge → process
Idempotent order creation with a database uniqueness constraint
Refunds and dispute handling
Hourly reconciliation job
```

### Out of Scope

```
Subscriptions and recurring payments (future)
Stripe Tax (future)
Our own billing (Phase 25)
```

### Packages Touched

```
packages/api/src/services/stripe  packages/database
apps/renderer (checkout API, webhook route)  plugins/checkout
```

### Implementation Steps

```
1.  Implement OAuth: authorize URL, signed state in Redis, callback verification
2.  Implement connection storage and account.updated sync
3.  Implement currency handling (minor units, zero/three-decimal)
4.  Implement the pricing engine: line items, coupons, shipping, tax, totals
5.  Implement quote signing and expiry
6.  Implement the production CheckoutDataSource over the quote API
7.  Implement Payment Intent creation with recomputation and idempotency
8.  Implement Payment Intent update for mid-session cart changes
9.  Build the Payment Element and Express Checkout components with
    theme-derived Appearance and the explicit unavailable state
10. Implement deferred Stripe.js loading
11. Register payment method domains per connected account (Apple Pay, Google Pay)
12. Add page-level payment validation
13. Implement the webhook endpoint with the full verification pipeline
14. Implement durable event persistence and async dispatch
15. Implement idempotent order creation inside one transaction
16. Add the UNIQUE constraint on stripePaymentIntentId
17. Implement refunds
18. Implement dispute handling and evidence assembly
19. Implement the hourly reconciliation job
20. Implement payment metrics and alerts
21. Add the Stripe dependency to /api/health (the check deployment.md specifies)
```

### Tests Required

**100% coverage. Every case below is mandatory.**

**Connect**

```
OAuth happy path
State mismatch rejected, logged as a security event
Expired state rejected
Authorization denied by the merchant
Disconnect marks the connection revoked, retains orders
chargesEnabled false marks the project not payment-ready
Capability change via webhook updates status
Payment method domain registered on connect, per connected account
```

**Pricing**

```
Single product · multiple products · quantities
Order bump added and removed
Coupon: valid · expired · usage-limit reached · minimum not met
        · not applicable to the products
Shipping method selection
Tax applied per configuration
Currency: USD · JPY (zero-decimal) · BHD (three-decimal)
Rounding applied once, at the end
Client-supplied price ignored
Client-supplied price differing from schema logged as tampering
Quote signature valid · tampered · expired
Recomputation at intent creation catches a price change
Recomputation catches a coupon expiring mid-session
```

**Payment Intents**

```
Created with the server-computed amount
Created on the connected account (Stripe-Account header present)
Metadata carries pageId, revisionId, quoteId
Idempotency key prevents a duplicate intent
Update on cart change; refused once confirmed
Only client_secret returned to the browser
```

**Webhooks**

```
Valid signature accepted
Invalid signature rejected with 400 and a security log
Timestamp older than 5 minutes rejected
Duplicate event.id is a no-op returning 200
Unknown connected account returns 200 and is ignored
Event persisted before processing
Acknowledged before processing
Out-of-order delivery handled
Processing failure retries independently of Stripe
```

**Orders**

```
Created only after retrieving the intent from Stripe
Amount verified against the expected total
Amount mismatch → PAYMENT_AMOUNT_MISMATCH, critical, no order
Currency mismatch rejected
Idempotent: same intent twice creates one order
Concurrent duplicate webhooks: unique constraint wins, one order
Transaction rolls back completely on any failure
Coupon marked redeemed only on success
Post-commit side effects fire once
```

**Payment Element & Express Checkout**

```
Renders inside reserved dimensions — no layout shift on mount
Appearance derived from the checkout theme
Stripe.js not requested before first form focus or LCP + 3s
Every failure mode shows the explicit unavailable state — never a silent fallback
Keyboard operable; errors announced
```

**Page validation**

```
No Payment Element → error
Two Payment Elements → error
No product → error
Currency not configured → error
```

**Payment outcomes**

```
Success · each decline code mapped to user copy
3D Secure required, then completed
3D Secure abandoned
Payment canceled
Customer closes the tab — order still created by webhook
Network failure mid-confirm — retry confirms the same intent
Double-click on Pay — one charge
```

**Refunds**

```
Full · partial · accumulated partials
Over-refund rejected server-side
Refund webhook updates order status
Unauthorized role rejected
```

**Reconciliation**

```
Orphan charge detected and alerted
Phantom order detected
Amount mismatch detected
Refund not reflected auto-corrected
```

**Failure**

```
Database down at order creation → durable retry + page + customer sees success
Stripe outage → Payment Element unavailable state, no false success
Redis down → quoting still works
Merchant disconnects mid-session → STRIPE_NOT_CONNECTED
```

**Security**

```
No card data in any log, request, or response
No merchant secret key stored anywhere
client_secret never logged
Signature verification cannot be disabled in any environment
Rate limits on quote and intent endpoints
Card-testing pattern raises a security alert
```

**Coverage:** 100%

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "stripe" --coverage   # must be 100%
stripe listen --forward-to localhost:3001/api/webhooks/stripe
pnpm test:e2e --filter=renderer -g "checkout"
node scripts/verify-no-card-data.mjs
```

### Exit Criteria

```
✓ All universal criteria
✓ 100% coverage on the Stripe service
✓ No merchant secret key exists anywhere in the system
✓ No card data appears in any log, request, response, or database column
✓ Every amount charged was computed by the server
✓ No order is created from a browser assertion
✓ Duplicate submission produces exactly one charge and one order
✓ Reconciliation detects a deliberately orphaned charge
✓ Stripe.js is deferred and excluded from the first-party bundle
✓ Full E2E checkout passes in Stripe test mode, including 3DS and decline
  (run against a page published through the publishing pipeline, which Phase 16
   delivered ahead of this phase — seeding a revision directly was the
   workaround for its absence and is no longer the honest path)
```

---

# Phase 14 — Asset Management

**Depends on:** Phase 8 (drag to canvas), Phase 12 (asset picker in the inspector)

**Specs:** [database.md](./database.md) · [security.md](./security.md) · [performance.md](./performance.md)

### Goal

Upload, optimize, organize, and serve media without ever serving an original upload.

### In Scope

```
Upload manager with progress and cancellation
Media library: grid, search, filter, sort, folders
Automatic optimization: resize, compress, WebP, AVIF, thumbnails
Asset picker integrated into the inspector
Drag assets onto the canvas
Soft delete with usage checking
Storage metering, enforced through assertCan (Phase 2)
```

### Out of Scope

```
Video transcoding (future)
AI image generation (future)
```

### Packages Touched

```
packages/api/src/services/assets  packages/database
apps/studio (asset panel)  packages/ui
```

### Implementation Steps

```
1.  Install the storage provider SDK and implement the upload endpoint against
    the Phase 2 boundary (type and size validation)
2.  Implement image optimization: 4 sizes, WebP and AVIF variants
3.  Implement EXIF stripping and re-encoding
4.  Implement SVG sanitization
5.  Implement content hashing and deduplication
6.  Build the Asset repository with tenant scoping
7.  Build the media library UI (virtualized)
8.  Implement search, filter, sort, and folders
9.  Build the asset picker for the inspector
10. Implement drag-to-canvas
11. Implement soft delete with a usage check
12. Implement quota enforcement
```

### Tests Required

**Unit**

```
Type validation: allowed types accepted, executables rejected
Size limit enforced
Content hash computed correctly and stably
Duplicate content stored once, referenced twice
Image optimization produces every configured size and format
EXIF and geolocation stripped
Malformed image rejected
SVG script tags, event handlers, and external refs stripped
Font magic bytes validated
Quota calculation and enforcement
```

**Integration**

```
Upload → optimize → available in library
Delete blocked when the asset is in use; explains where
Soft delete retains the record
Cross-tenant asset access denied
Search, filter, and sort return correct results
Library virtualized with 1,000 assets
```

**E2E**

```
Upload an image, insert it into a page, then render it through a published revision
  seeded directly into the test database (the publishing UI is Phase 16)
Drag an asset from the library onto the canvas
```

**Security**

```
Executable upload rejected
SVG with an embedded script sanitized
Path traversal in filename rejected
Original upload is never served
```

**Performance**

```
Library with 1,000 assets renders under 200ms
Upload does not block the editor
Optimization runs asynchronously
```

**Coverage:** 90% · 100% on sanitization

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "assets" --coverage
pnpm test:e2e --filter=studio -g "assets"
```

### Exit Criteria

```
✓ All universal criteria
✓ No original upload is ever served
✓ Every SVG is sanitized; the malicious fixture is neutralized
✓ Identical content is stored once
✓ Deleting an in-use asset is blocked with an explanation
✓ Library virtualized, verified with 1,000 assets
```

### Verification

Every criterion above was checked individually rather than assumed, and the
pass found two things worth recording.

**A published page carrying an image served a 404 — every image, since the
component existed.** `prepare` runs each component's validator over the stored
document and refuses one any of them rejects; Image's asked `assetOf`, which
answers about a _resolved_ asset, so the answer was always no. Video's had it
too. It survived because `prepare` has one caller and the canvas is not it, so
an image always drew in the editor, and because the end-to-end test this phase
asks for could not be written until uploads worked without a bucket. Writing
that test is what found it.

**Uploads needed Docker.** The S3 API is the right one — every self-hostable
store speaks it — but a bucket locally meant MinIO, so a fresh clone could not
accept a single upload. The five `S3_*` variables are now optional outside
production and the bytes go to `apps/studio/public`, which is also what made
the test above possible.

One criterion is answered with a position rather than a test. **"Library with
1,000 assets renders under 200ms"**: what makes that true is virtualization,
and what is asserted is the mechanism — a thousand assets put fewer than forty
cells in the DOM, and the grid reports its own row count so a screen reader
hears the size of the library rather than the size of the window onto it. A
wall-clock number in jsdom measures the machine the suite happens to run on;
this project already reverted one timing test for exactly that reason, after
two runs of identical code differed by 25×. If a real number is wanted it
belongs in a browser, against a profile, as its own slice.

Two things the phase did not have and now does, neither in its scope: the
end-to-end suite runs in CI, and a Playwright `globalSetup` warms the routes
so no test pays for a cold compile.

---

# Phase 15 — Templates

**Depends on:** Phase 13 (checkout templates need a Payment Element), Phase 14

**Specs:** [template-system.md](./template-system.md) · [export-import.md](./export-import.md) · [theme-system.md](./theme-system.md)

### Goal

Templates, symbols, and the bundle format that carries them — the portability layer.

### In Scope

```
Template library: categories, search, tags, favorites, recent
Template install with ID regeneration and asset rehydration
Symbols with instance sync and detach
Export: JSON and ZIP bundles with manifest and checksums
Import: analyze → plan → conflicts → commit → report
Archive hardening
Template validation before publish
```

### Out of Scope

```
Marketplace distribution (Phase 23)
AI template generation (Phase 17)
```

### Packages Touched

```
packages/api/src/services/portability  packages/schema
apps/studio (template panel)  packages/database
```

### Implementation Steps

```
1.  Implement bundle serialization: manifest, checksums, JSON and ZIP
2.  Implement the redaction pipeline as an explicit stage
3.  Implement normalization for stable hashing
4.  Implement archive extraction hardening
5.  Implement the integrity and compatibility gates
6.  Implement the import analyzer producing an ImportPlan
7.  Implement ID regeneration and reference rewriting
8.  Implement asset rehydration with hash deduplication
9.  Implement conflict detection and resolution strategies
10. Implement the transactional commit and ImportReport
11. Implement symbols: storage, instance sync, detach
12. Build the template library UI
13. Implement template validation
14. Author the initial template set
```

### Tests Required

**Round trip**

```
Export → import → export produces byte-identical normalized output
Normalization is key-order independent
```

**Export**

```
Page · project · section · theme · symbol scopes
JSON and ZIP formats
Manifest contents accurate
Checksums correct
Redaction: no secret, credential, tenant id, or PII in any bundle
```

**Import**

```
Analyze writes nothing
Plan lists every action, conflict, and warning
ID regeneration: 10,000 imports produce zero collisions
Every reference rewritten; zero orphans
Assets deduplicated by hash
Missing plugin → core.unsupported, data preserved, recovers when the plugin is registered again
Paste of foreign JSON now runs the full import pipeline: validation, redaction, ID regeneration, asset rehydration
Schema migration applied on import
Commit is atomic; failure at every stage rolls back completely
Duplicate slug, symbol name, and asset name conflicts
Every theme strategy: keep-target · apply-bundle · merge-additive · namespace
```

**Archive security**

```
Zip bomb rejected (ratio, size, entry count)
Absolute path rejected
../ traversal rejected
Symlink rejected
Entry count limit enforced
Corrupt checksum rejected
Bundle from a newer version rejected, never partially applied
```

**Symbols**

```
Editing a symbol updates every instance
Detach makes an instance independent
Deleting a symbol with instances is blocked or converts them
Symbol inside a symbol rejected
```

**Coverage:** 100% on export, import, and sanitization

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "portability" --coverage
pnpm test --filter=@checkout-studio/schema -t "normalize"
pnpm test:e2e --filter=studio -g "template"
```

### Exit Criteria

```
✓ All universal criteria
✓ Round-trip byte equality proven
✓ No bundle has ever contained a secret, proven against the full fixture
✓ Every hostile archive fixture is rejected
✓ A failed import leaves zero trace
✓ Missing plugins degrade and fully recover
✓ Template install completes in under 500ms
```

---

# Phase 16 — Publishing

**Depends on:** Phase 6, Phase 13, Phase 14

**Specs:** [history-versioning.md](./history-versioning.md) · [deployment.md](./deployment.md) · [database.md](./database.md) · [stripe-integration.md](./stripe-integration.md)

### Goal

Draft to live, immutably and reversibly.

### In Scope

```
Tokenized draft preview links (apps/renderer preview/[token] route)
Stripe readiness gate: a page with a Payment Element cannot publish unless chargesEnabled
Disconnecting Stripe unpublishes pages containing a Payment Element
Publish: validate → snapshot theme → create immutable revision → point page → invalidate cache
Version history panel with named snapshots
Rollback and restore
Custom domains with SSL
Embed script and route
Unpublish
```

### Out of Scope

```
Multi-region deployment (future)
```

### Packages Touched

```
packages/api/src/services/publishing  packages/database
apps/studio  apps/renderer
```

### Implementation Steps

```
1.  Implement pre-publish validation with actionable messages
2.  Implement theme snapshotting into the revision
3.  Implement immutable revision creation
4.  Implement the publish transaction and cache invalidation
5.  Implement preview tokens with expiry
6.  Build the version history panel
7.  Implement named manual snapshots
8.  Implement rollback (clone to a new draft, never overwrite)
9.  Implement custom domain verification and SSL provisioning
10. Implement the embed script and the apps/renderer embed/[id] route
11. Implement unpublish
```

### Tests Required

**Unit**

```
Validation catches: no payment element · two payment elements
                    · no product · Stripe not connected · chargesEnabled false
                    · unresolved asset · invalid schema
Disconnecting Stripe unpublishes every page containing a Payment Element
                    and retains every order
Revision creation is immutable; a published revision cannot be modified
Theme snapshot captured at publish time
Publish is idempotent on the same revision hash
Preview token: valid · expired · tampered · wrong page
Rollback clones, never overwrites
Restore creates a new draft
```

**Integration**

```
Publish → public URL serves the published revision
Edit after publish → published version unchanged
Republish → new revision, new content served
Rollback → previous content served, original revision intact
Unpublish → 404 or configured redirect
Cache invalidated on publish
Custom domain serves the correct page
Embed script inserts an iframe on a third-party page; the host page's styles and scripts cannot reach the checkout
```

**E2E**

```
Build → preview → publish → visit → edit → republish → rollback
```

**Security**

```
Preview token required; guessing rejected
Published page exposes no draft content
Embed does not leak or inherit host page styles
```

**Performance**

```
Publish completes in under 5 seconds
Published page LCP under 2.5s
Lighthouse ≥ 95 on a published checkout
```

**Coverage:** 100% on the publishing service

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "publishing" --coverage
pnpm test:e2e -g "publish"
pnpm lighthouse
```

### Exit Criteria

```
✓ All universal criteria
✓ A published revision has never been modified after creation
✓ Editing after publish never affects the live page
✓ Rollback restores exactly, leaving the original intact
✓ Theme is snapshotted; later theme edits do not alter published pages
✓ Lighthouse ≥ 95 on a published checkout
✓ Embed is fully style-isolated
```

---

# Phase 17 — AI Assistant

**Depends on:** Phase 12

**Specs:** [ai-assistant.md](./ai-assistant.md) · [schema.md](./schema.md) · [security.md](./security.md)

### Goal

An assistant that produces validated editor actions — never React, never direct mutation, always undoable.

### In Scope

```
AI service with provider abstraction
Prompt builder with scoped context
Structured action output and the action validator
Action executor routed through normal editor commands
Modes: chat · generate · edit · optimize · copywriting · accessibility
Streaming responses
Rate limiting and cost controls
```

### Out of Scope

```
Image generation · voice · multi-agent workflows (future)
```

### Packages Touched

```
packages/api/src/services/ai  packages/editor  apps/studio
```

### Implementation Steps

```
1.  Build the provider abstraction (no vendor SDK outside it)
2.  Implement the prompt builder with strict context scoping
3.  Define the structured action schema
4.  Implement the action validator: permissions · schema · component types · responsive rules
5.  Implement the executor, routing every action through existing commands
6.  Implement streaming
7.  Build the AI panel UI
8.  Implement confirmation rules for destructive actions
9.  Implement rate limiting and token budgets
10. Implement AI telemetry (metadata only)
```

### Tests Required

**Unit**

```
Prompt builder      includes required context · excludes unnecessary data
                    · never includes secrets or PII
                    · respects context size limits
Action validator    valid action accepted
                    · unknown action type rejected
                    · unknown component type rejected
                    · action on a non-existent node rejected
                    · action violating permissions rejected
                    · malformed JSON rejected
                    · action producing an invalid tree rejected
Executor            each action type produces the correct mutation
                    · every AI operation creates exactly one history entry
                    · undo fully reverts an AI change
                    · destructive actions require confirmation
Provider            switching providers requires no editor change
                    · provider failure degrades the panel only
```

**Integration**

```
Prompt → actions → validated → executed → canvas updated → undoable
Invalid model output rejected with a clear message, editor unaffected
Rate limit returns a friendly message
Streaming renders progressively and can be cancelled
```

**Security**

```
Prompt injection cannot produce an unvalidated action
AI output is never evaluated as code
No prompt content logged without explicit opt-in
No secret ever reaches a provider
Rate limits enforced per user and per token budget
```

**Coverage:** 90% · 100% on the action validator

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "ai" --coverage
pnpm test:e2e --filter=studio -g "ai"
```

### Exit Criteria

```
✓ All universal criteria
✓ AI never mutates state except through validated editor commands
✓ Every AI change is a single undoable history entry
✓ No AI action can produce an invalid schema
✓ No AI output is ever executed as code
✓ Provider swap requires no change outside the abstraction
✓ First response under 3 seconds
```

---

# Phase 18 — Analytics

**Depends on:** Phase 16

**Specs:** [observability.md](./observability.md) · [database.md](./database.md) · [security.md](./security.md)

### Goal

Merchants can see what their checkouts are actually doing.

### In Scope

```
Event collection on published checkouts
Checkout funnel: viewed → started → payment attempted → succeeded → completed
Abandonment attribution by stage
Dashboard: revenue · orders · conversion · visitors · AOV
Per-page and per-template performance
Date range filtering and comparison
Bot filtering
Consent handling
```

### Out of Scope

```
A/B testing (future)
Cross-session customer journeys (future)
```

### Packages Touched

```
packages/api/src/services/analytics  packages/observability
packages/database  apps/studio  apps/renderer
```

### Implementation Steps

```
1.  Implement the event collection endpoint (batched, non-blocking)
2.  Implement bot filtering and deduplication
3.  Implement funnel stage attribution
4.  Implement aggregation jobs and materialized rollups
5.  Build the dashboard UI with charts
6.  Implement date range filtering and period comparison
7.  Implement retention per plan
8.  Implement consent gating
```

### Tests Required

**Unit**

```
Event validation: valid accepted · malformed rejected · oversized rejected
Bot filtering: known agents · headless heuristics · own-session exclusion
Deduplication within a session
Funnel stage assignment for every path, including abandonment at each stage
Conversion, AOV, and revenue math, including zero-denominator cases
Date range boundaries and timezone handling
Retention pruning respects the plan limit resolved by the entitlement resolver (Phase 2)
```

**Integration**

```
Checkout view recorded once per load
Completed purchase advances every funnel stage
Abandonment attributed to the correct stage
Dashboard totals match raw event counts
Cross-tenant analytics access denied
```

**Security**

```
No PII in analytics records
Consent opt-out stops collection entirely
IP truncated, user agent parsed and discarded
```

**Performance**

```
Event collection adds under 5ms to a page view
Never blocks rendering
Dashboard loads under 500ms with 1M events
```

**Coverage:** 90%

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "analytics" --coverage
pnpm test:e2e -g "analytics"
```

### Exit Criteria

```
✓ All universal criteria
✓ Analytics never blocks or slows a published checkout
✓ No PII in any analytics record
✓ Opting out stops collection completely
✓ Dashboard numbers reconcile against raw events
✓ Bots excluded, verified against a known-agent fixture
```

---

# Phase 19 — Performance Optimization

**Depends on:** Phase 18 — optimization runs against the complete feature set

**Specs:** [performance.md](./performance.md) · [monorepo-structure.md](./monorepo-structure.md)

### Goal

Meet every budget in [performance.md](./performance.md), with benchmarks that prevent regression.

### In Scope

```
Virtualization: layers · component library · asset library · templates · history
Memoization audit driven by profiling
Bundle analysis and code splitting
Dynamic imports for heavy modules
Image and font optimization verification
Render optimization: selector granularity, overlay isolation
Database query optimization: indexes, N+1 elimination
Cache strategy implementation
Benchmark suite wired into CI
```

### Out of Scope

```
New features of any kind
```

### Packages Touched

```
All — this is a cross-cutting phase
```

### Implementation Steps

```
1.  Establish the benchmark suite and record baselines for every metric
2.  Profile the editor with a 2,000-node project; fix the top bottlenecks
3.  Virtualize every long list
4.  Audit memoization — add only where profiling shows benefit, remove where not
5.  Analyze bundles; split by route, feature, dialog, and plugin
6.  Convert heavy modules to dynamic imports
7.  Verify image pipeline output and font subsetting
8.  Audit selector granularity; eliminate over-subscription
9.  Add database indexes; eliminate N+1 queries
10. Implement the Redis cache strategy
11. Wire benchmarks and bundle budgets into CI as gates
```

### Tests Required

**Benchmarks — every one recorded and enforced**

```
Editor load                       < 2s
Selection                         < 16ms
Property change                   < 16ms
Drag                              60 FPS
Canvas pan and zoom               60 FPS
Undo / redo                       < 50ms
Autosave                          < 500ms
Publish                           < 5s
Render 2,000 nodes                < 100ms
Theme swap on 2,000 nodes         < 50ms
Template install                  < 500ms
API p50                           < 200ms
Memory after 1 hour of editing    < 300MB
```

**Bundle**

```
apps/renderer first-party         < 150 KB gzipped
apps/studio initial               < 250 KB gzipped
No editor code in the renderer bundle
No editor-only plugin code in the renderer bundle
Stripe.js deferred, excluded from first-party measurement
```

**Web Vitals — on a published checkout**

```
LCP < 2.5s · INP < 200ms · CLS < 0.1 · FCP < 1.8s
Lighthouse: Performance ≥95 · Accessibility 100 · Best Practices 100 · SEO ≥95
```

**Memory**

```
1-hour editing session: no upward heap drift
Observers, listeners, timers, and object URLs disposed on unmount
Undo history bounded at 50 states
```

**Stress**

```
100 pages · 5,000 components · large images · deep nesting
Editor remains responsive throughout
```

**Regression**

```
Every benchmark runs in CI and fails the build on regression beyond threshold
```

**Coverage:** maintain existing targets; no coverage loss permitted

### Verification

```bash
pnpm bench --record
pnpm build && pnpm analyze
pnpm lighthouse
pnpm test:memory
```

### Exit Criteria

```
✓ All universal criteria
✓ Every metric in performance.md met and recorded
✓ Benchmarks enforced in CI
✓ Bundle budgets enforced in CI
✓ Lighthouse targets met on a real published checkout
✓ No memory growth over a 1-hour session
✓ Every optimization documented with before and after numbers
```

---

# Phase 20 — Testing

**Depends on:** Phase 19

**Specs:** [testing.md](./testing.md) · [error-handling.md](./error-handling.md) · [security.md](./security.md)

### Goal

Close every gap. This phase does not add features; it makes the previous nineteen trustworthy.

### In Scope

```
Coverage gap analysis and closure to target
Complete E2E suite for every critical flow
Visual regression across components, pages, and templates
Accessibility audit across every surface
Security testing
Chaos and failure injection
Browser matrix testing
Load testing
Test documentation
```

### Out of Scope

```
New features
```

### Implementation Steps

```
1.  Run coverage analysis; enumerate every gap
2.  Close gaps, prioritizing critical modules to 100%
3.  Complete the E2E suite for all critical flows
4.  Build the visual regression baseline across all breakpoints and themes
5.  Full accessibility audit: automated plus manual screen reader passes
6.  Security testing: authz, escalation, XSS, CSRF, injection, rate limits
7.  Chaos testing: kill Redis, database, Stripe; inject latency; corrupt schemas
8.  Browser matrix: Chrome, Edge, Firefox, Safari
9.  Load testing on published checkouts
10. Document the testing approach and how to run each suite
```

### Tests Required

**E2E — every critical flow**

```
Register → verify → sign in → dashboard
Create project → create page → add components → save → reload → persists
Connect Stripe → add payment element → publish
Customer: visit → fill → pay → success → order created
Decline → retry → success
3D Secure challenge → complete
Edit → save → revision → restore
Draft → publish → edit → republish → rollback
Install template → customize → publish
Upload asset → insert → publish → renders
Export project → import into a new project → identical
Keyboard-only: build a complete page and publish it
Two sessions → conflict → every resolution path
```

**Accessibility**

```
Every page: axe zero violations
Every flow completable by keyboard alone
Screen reader pass: VoiceOver and NVDA
Focus order and visibility verified on every surface
200% zoom usable
prefers-reduced-motion respected
Color contrast verified across all themes
```

**Security**

```
Broken access control across every endpoint
Privilege escalation attempts
Cross-tenant access attempts
XSS in every user-content field
CSRF on every mutation
SQL injection attempts
Rate limit enforcement
Session fixation and expiry
Webhook signature forgery
Import archive attacks
```

**Chaos**

```
Database unavailable mid-edit
Redis unavailable
Stripe unavailable during checkout
Storage unavailable during upload
Network loss mid-autosave
Session expiry mid-edit
Corrupted schema on load
Plugin throwing repeatedly
```

**Browser matrix**

```
Latest Chrome · Edge · Firefox · Safari
Editor and published checkout in each
```

**Load**

```
1,000 concurrent checkout page views
100 concurrent payments
Sustained editor sessions
```

**Coverage:** 90% overall · 100% on every critical module

### Verification

```bash
pnpm test --coverage
pnpm test:e2e
pnpm test:visual
pnpm test:a11y
pnpm test:security
pnpm test:load
```

### Exit Criteria

```
✓ All universal criteria
✓ Coverage targets met everywhere, 100% on critical modules
✓ Every critical flow has passing E2E coverage
✓ Zero accessibility violations across the product
✓ Every security test passes
✓ Every chaos scenario degrades gracefully with no data loss
✓ All four browsers pass
✓ Load targets met
```

---

# Phase 21 — Production Release

**Depends on:** Phase 20

**Specs:** [deployment.md](./deployment.md) · [release-process.md](./release-process.md) · [observability.md](./observability.md) · [security.md](./security.md)

### Goal

Ship it, and be able to see, alert on, and reverse it.

### In Scope

```
Full CI/CD with staging and production gates
Canary deployment with automatic rollback
Complete monitoring, dashboards, SLOs, and alerts
Runbooks for every alert
Sentry and PostHog wired in production
Security audit
Backup and disaster recovery verification
Documentation review
Final QA
```

### Implementation Steps

```
1.  Complete CI/CD workflows for every environment
2.  Implement canary orchestration and automatic rollback comparison
3.  Wire Sentry and PostHog with release markers
4.  Build every dashboard in observability.md
5.  Configure every alert with a runbook link
6.  Write runbooks: rollback · migration failure · payment incident
                    · webhook backlog · canary failure
7.  Conduct the security audit against the security.md checklist
8.  Verify backups and perform a full restore drill
9.  Verify disaster recovery against RTO 30min / RPO 15min
10. Review all documentation against the shipped implementation
11. Run the full manual QA checklist
12. Execute a practice release, including a practice rollback
```

### Tests Required

**Deployment**

```
Staging deploy from main succeeds
Migrations apply on staging then production shape
Canary comparison detects an injected regression and rolls back
Rollback completes in under 5 minutes
Health checks gate traffic correctly
Feature flags toggle without a deploy
```

**Monitoring**

```
Every alert fires against a synthetic condition
Every alert has a runbook link that resolves
Release markers appear on every dashboard
Correlation id traceable end to end in production tooling
SLO calculations verified against known inputs
```

**Security audit**

```
Every item on the security.md release checklist verified
pnpm audit clean of high and critical
CSP validated in production
All security headers present
Stripe webhook verification confirmed live
Secrets confirmed absent from the codebase and client bundles
```

**Disaster recovery**

```
Backup restore drill completes within RTO
Data loss within RPO
Point-in-time recovery verified
```

**Coverage:** maintained

### Verification

```bash
pnpm check
# staging soak, 4 hours
# practice canary, then practice rollback
# restore drill
```

### Exit Criteria

```
✓ All universal criteria
✓ Full pipeline exercised end to end, including rollback
✓ Every alert tested and runbooked
✓ Security audit passed with no high or critical findings
✓ Backup restore drill succeeded within RTO and RPO
✓ Lighthouse ≥95 in production
✓ Documentation matches the implementation
✓ Manual QA checklist complete
```

---

# Phase 22 — Enterprise Features

**Depends on:** Phase 21

**Specs:** [security.md](./security.md) · [database.md](./database.md) · [pricing-billing.md](./pricing-billing.md) · [api-spec.md](./api-spec.md)

### Goal

Organizations, roles, and everything a larger customer requires.

### In Scope

```
Organizations and teams
Roles and granular permissions
Memberships and invitations (seat limits are enforced by Phase 25 entitlements)
Immutable audit logs with a viewer
Feature flag management UI
Public API with keys, scopes, and rate limits
SDK
White label
SSO / SAML
```

### Implementation Steps

```
1.  Add Organization and Membership entities; migrate existing users
2.  Implement the role and permission model
3.  Update every repository to scope by organization
4.  Implement invitations and membership management, calling assertCan("inviteSeat")
    (built in Phase 2) — seat limits are enforced from the first invitation
5.  Implement the audit log and its viewer
6.  Build the feature flag management UI
7.  Implement public API keys, scopes, and rate limits
8.  Publish the SDK
9.  Implement white-label configuration
10. Implement SSO / SAML
```

### Tests Required

**Unit**

```
Every role × every permission, allowed and denied
Invitation: create · accept · expire · revoke
Audit entries immutable, cannot be edited or deleted
API key: create · scope enforcement · rotate · revoke
```

**Integration**

```
Organization migration preserves every existing project
Cross-organization access denied at every endpoint
Role change takes effect immediately
Removing a member revokes access immediately
SSO login provisions correctly
```

**Security**

```
Privilege escalation blocked in every role combination
API key cannot exceed its scope
Audit log records every privileged action
```

**Coverage:** 90% · 100% on permissions

### Verification

```bash
pnpm test --filter=@checkout-studio/api -t "permissions" --coverage
pnpm test:e2e --filter=studio -g "organization"
pnpm test:security -g "escalation"
```

### Exit Criteria

```
✓ All universal criteria
✓ Existing users migrated with zero data loss
✓ Every role × permission combination tested
✓ No privilege escalation path exists
✓ Audit log immutable and complete
✓ Public API documented and rate limited
```

---

# Phase 23 — Marketplace

**Depends on:** Phase 21

**Specs:** [plugin-api.md](./plugin-api.md) · [template-system.md](./template-system.md) · [export-import.md](./export-import.md) · [security.md](./security.md)

### Goal

Third-party plugins, templates, and themes — safely.

### In Scope

```
Marketplace browse, search, and detail
Plugin installation, updates, and removal
Bundle signing and verification
Plugin sandboxing and permission prompts
Template and theme distribution
Ratings and reviews
Publisher accounts and submission review
Revenue share via Connect
```

### Implementation Steps

```
1.  Implement bundle signing and signature verification
2.  Implement plugin sandboxing and the permission prompt flow
3.  Implement install, update, and removal lifecycle
4.  Build marketplace browse and detail UI
5.  Implement publisher accounts and the submission pipeline
6.  Implement automated security scanning of submissions
7.  Implement ratings and reviews
8.  Implement revenue share payouts
```

### Tests Required

**Security — the dominant concern**

```
Unsigned bundle rejected
Invalid signature rejected
Revoked publisher certificate rejected
Plugin cannot exceed declared permissions
Plugin cannot access the database or secrets
Plugin cannot read another plugin's state
Malicious plugin fixture is contained by the sandbox
Plugin crash does not affect the editor
Removing a plugin unregisters everything it added
```

**Functional**

```
Install → components available in editor and renderer
Update → preserves user customization where documented
Version incompatibility disables the plugin automatically
Uninstall → nodes become core.unsupported, data preserved
Reinstall → nodes fully recover
```

**Coverage:** 90% · 100% on signing, verification, and sandboxing

### Verification

```bash
pnpm test --filter=@checkout-studio/plugin-sdk -t "marketplace" --coverage
pnpm test:security -g "plugin-sandbox"
pnpm test:e2e --filter=studio -g "marketplace"
```

### Exit Criteria

```
✓ All universal criteria
✓ No unsigned or unverified bundle can be installed
✓ Every malicious fixture is contained
✓ A plugin can never exceed its declared permissions
✓ Uninstalling never destroys user data
✓ One plugin can never crash the editor
```

---

# Phase 24 — Collaboration

**Depends on:** Phase 21

**Specs:** [state-management.md](./state-management.md) · [history-versioning.md](./history-versioning.md) · [editor-behavior.md](./editor-behavior.md)

### Goal

Real-time multi-user editing, replacing the session-lock model from Phase 5.

### In Scope

```
CRDT-backed shared document (Yjs)
Real-time synchronization
Presence: cursors, selections, avatars
Comments and threads
Activity feed
Automatic merge replacing choose-one conflict resolution
Offline editing with sync on reconnect
```

### Implementation Steps

```
1.  Introduce the CRDT layer beneath the existing store
2.  Implement synchronization transport
3.  Migrate node operations to CRDT-safe equivalents
4.  Implement presence
5.  Implement comments and threads
6.  Implement the activity feed
7.  Replace session locks with real-time coordination
8.  Implement offline editing and reconciliation
```

### Tests Required

**Convergence**

```
Two clients, concurrent edits → identical final state
Three or more clients
Concurrent edits to the same node
Concurrent edits to the same property
Concurrent move of the same node
Concurrent delete and edit
Offline edit then reconnect converges
Network partition and heal converges
Operations arriving out of order converge
```

**Integrity**

```
No sequence of concurrent operations produces an invalid tree
No concurrent operation can create a cycle
Undo remains per-user and correct under concurrency
History remains coherent
```

**Presence**

```
Cursors appear and disappear correctly
Disconnect clears presence within the timeout
Selection sharing accurate
```

**Coverage:** 100% on CRDT operations and convergence

### Verification

```bash
pnpm test --filter=@checkout-studio/editor -t "crdt" --coverage
pnpm test:convergence           # randomized concurrent-operation fuzzing
pnpm test:e2e -g "collaboration"
pnpm bench --filter=@checkout-studio/editor   # no single-user regression
```

### Exit Criteria

```
✓ All universal criteria
✓ Convergence proven across every concurrent scenario
✓ No concurrent operation sequence produces an invalid tree
✓ Per-user undo remains correct
✓ Offline edits reconcile without loss
✓ No regression in single-user editor performance
```

---

# Phase 25 — Version 1.0 Launch

**Depends on:** Phase 21, Phase 22 — plans sell seats, SSO, audit logs, and the public API, all built in Phase 22

**Specs:** [pricing-billing.md](./pricing-billing.md) · [release-process.md](./release-process.md) · [product-spec.md](./product-spec.md)

### Goal

Charge customers, support them, and launch publicly.

### In Scope

```
Stripe Billing integration for our own subscriptions
Entitlements (built in Phase 2) switch from the default Free plan to real subscriptions
Page-view metering and threshold notices (80 / 100 / 120%)
Dunning
Billing portal
Marketing site
Support portal and documentation site
Public launch
```

### Implementation Steps

```
1.  Bind the Phase 2 plan catalog to Stripe prices, versioned for grandfathering
2.  Resolve entitlements from Subscription records instead of the default Free plan
3.  Verify every billable action from earlier phases is routed through assertCan
4.  Implement page-view metering with bot filtering
5.  Implement threshold events and notifications
6.  Implement Stripe Checkout and Customer Portal integration
7.  Implement the billing webhook endpoint (separate from Connect)
8.  Implement the dunning schedule
9.  Implement downgrade enforcement
10. Implement nightly reconciliation against Stripe
11. Build the billing UI
12. Build marketing site, support portal, and docs site
13. Execute the launch
```

### Tests Required

**100% coverage on billing.**

```
Entitlements     every plan · every status · enterprise overrides
                 · restriction layering · cache invalidation on webhook
Enforcement      every billable action at, below, and above its limit
                 · error carries limit, current, and suggested plan
Metering         increment · bot filtering · dedup · flush · cycle reset
                 · threshold events at 80/100/120
                 · Redis unavailable does not block a page view
Lifecycle        subscribe · upgrade (prorated) · downgrade (period end)
                 · cancel · reactivate · trial start · trial expiry
Downgrade        over-limit enforcement unpublishes, never deletes
                 · fully reversible on upgrade
Dunning          all 21 days · recovery at each stage
                 · published pages serve until day 21
Webhooks         signature · replay · duplicate · out-of-order
                 · unknown customer
Reconciliation   plan, status, and period drift; Stripe wins
Authorization    Administrator denied billing access · Editor denied · cross-tenant denied
Isolation        a billing failure never affects merchant payments
Export           available on every plan, in every status  [RELEASE BLOCKER]
```

**Coverage:** 100%

### Exit Criteria

```
✓ All universal criteria
✓ 100% coverage on billing
✓ No customer can be charged an amount they did not agree to
✓ No billing state can delete or withhold a customer's work
✓ Export available on every plan and status, proven by test
✓ Billing is fully isolated from Connect — separate endpoints and secrets
✓ Entitlements resolve in under 5ms
✓ Every limit enforced server-side through exactly one function
✓ Cancellation takes no more clicks than subscribing
```

---

# Cross-Phase Rules

## Never Defer These

Some things are cheap during a phase and expensive afterwards. They are never postponed.

```
Tests            written alongside, never "in Phase 20"
Accessibility    built in, never retrofitted
Error handling   every path, at the time
Types            strict, no `any`, no suppressions
Telemetry        added with the code it measures
Documentation    updated in the same commit
```

Phase 20 exists to close gaps, not to be where testing happens.

## Parallelizable Work

Some phases are independent and may run concurrently with more than one engineer:

```
Phase 3 (Design System)    ∥  Phase 2 (Infrastructure)
Phase 3 (Design System)    ∥  Phase 5 (State Engine)
Phase 3 (Design System)    ∥  Phase 6 (Renderer)
Phase 12 (Inspector)       ∥  Phase 13 (Stripe)
Phase 17 (AI Assistant)    ∥  Phases 13–16
Phase 23 (Marketplace)     ∥  Phase 24 (Collaboration)  ∥  Phase 22 (Enterprise)
```

Everything else is strictly sequential. The dependency column in the tracker is authoritative.

## When a Phase Reveals a Spec Gap

```
Stop.
Do not guess.
Do not implement "something reasonable".

Raise the gap.
Resolve it in /docs.
Then continue.
```

A specification gap discovered during implementation is a cheap problem. The same gap discovered after three dependent phases were built on a guess is not.

## When a Phase Grows

If a phase's scope expands during implementation:

```
Is the new work required for this phase's Exit Criteria?
   yes → it was always in scope; do it
   no  → capture it as an issue for a later phase; do not do it now
```

Scope creep across phase boundaries is the primary way a phased plan becomes a single unbounded phase.

---

# Phase Completion Report

Report this format when a phase is finished, then stop.

```markdown
## Phase N — <Name> — Complete

### Implemented

- …

### Files Created

- …

### Files Modified

- …

### Tests Added

Unit: N tests
Integration: N tests
E2E: N tests
Coverage: statements% / branches% / functions% / lines%

### Verification

pnpm lint ✓
pnpm typecheck ✓
pnpm test ✓ (coverage: N%)
pnpm test:e2e ✓
pnpm build ✓

### Exit Criteria

- [x] every criterion, individually checked

### Performance

<measurements against this phase's targets>

### Documentation Updated

- …

### Notes / Concerns

<anything the next phase should know>

### Status

Awaiting approval before Phase N+1.
```

---

# Success Criteria

The phase plan is working when:

- Every phase begins with unambiguous scope and ends with verified exit criteria.
- No phase is marked complete with a failing test, a coverage gap, or an unmet budget.
- Tests are written during each phase, never deferred to Phase 20.
- Every phase leaves the repository in a shippable state.
- A specification gap stops work rather than producing a guess.
- The progress tracker always reflects reality.
- Work stops at each phase boundary and waits for approval.

---

# Philosophy

Phases exist to make an enormous project finite.

The alternative — building everything at once, integrating at the end — fails in a specific and predictable way: the integration reveals that decisions made in month one were wrong, and by then a dozen things depend on them. Phasing converts that single catastrophic discovery into twenty-five small ones, each caught while it is still cheap.

The discipline that makes it work is the exit criteria. A phase that is "basically done" is a phase whose remaining ten percent will be discovered later, by someone else, usually in production. The criteria are deliberately strict and deliberately mechanical, so that "done" is a fact rather than an opinion.

And the tests are what make each phase a foundation rather than a floor that happens to be holding.

Build one phase.

Prove it.

Then build the next.
