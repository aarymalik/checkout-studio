import { randomUUID } from "node:crypto"

import { expect, test, type BrowserContext, type Cookie, type Page } from "@playwright/test"

import { createAccount, removeAccount, signedInCookies, type Account } from "./support/account"
import { startDrag } from "./support/drag"
import { waitForHydration } from "./support/hydration"
import { createPage } from "./support/page"
/*
 * The module rather than the package. This process runs with
 * `--conditions=react-server` so that it can import the repositories, and the
 * editor's entry point reaches React's client exports, which that condition
 * removes. `autoscroll.ts` imports two types and nothing else, so it is safe
 * to read on its own — and reading it is the point: the band the product
 * pans in and the band these tests keep out of cannot drift apart.
 */
import { EDGE_ZONE } from "../../../packages/editor/src/canvas/autoscroll"

/**
 * Dragging, in a browser.
 *
 * The whole of Phase 8 shipped with integration tests in packages/editor and
 * nothing end to end: jsdom has no layout, so every rect in those tests is a
 * stub and no pointer had ever crossed a real canvas. The one real drag
 * anywhere in this suite was the panel-resize divider.
 *
 * ## Where to aim, and why it matters
 *
 * The frame is 1440px wide and the canvas region is narrower, so two things
 * are true at once: the centre of a desktop section is off the side of the
 * canvas, and a point near the canvas's own edge is inside the auto-scroll
 * band.
 *
 * The first version of these tests aimed 24px inside a node's left edge, which
 * is both. Auto-scroll began panning the canvas out from under the pointer —
 * `pan.x` drifted to 78 while the pointer sat still — so the projected point
 * left the frame and no drop resolved. I read that as the product being
 * broken, published it as a root cause, and it was the test.
 *
 * So: aim at the canvas region's horizontal centre, and use a node's own box
 * only for the vertical.
 *
 * ## The same trap, on the other axis
 *
 * That fix was half of one. The vertical kept picking nodes up 24px below
 * their own top edge, and the first node on a page starts at the canvas's top
 * edge — so the grip was 24px into the same 64px band, and the canvas panned
 * downwards instead of sideways. Under load it drifted 14px before the
 * pointer moved on, which put the pointer back over the node being dragged;
 * nothing can be dropped relative to itself, so no drop resolved, and the
 * indicator this file asserts was never going to appear. It failed on
 * `develop` after #226 having flaked for weeks before that.
 *
 * Measured rather than guessed: with the grip 24px from the canvas edge the
 * pan reached 14.39px and the indicator never appeared; moved clear of the
 * band, under the same throttling, the pan stayed at zero and the indicator
 * appeared at once.
 *
 * So a node is taken hold of by `grip`, which works out a point clear of the
 * band, and `aim` refuses a point inside it rather than flaking there. Both
 * read `EDGE_ZONE` from the editor, so the band and the tests avoiding it
 * cannot drift apart.
 */

/** Space between the auto-scroll band and where a pointer may rest. */
const CLEARANCE = 16

let account: Account
let session: Cookie[]
let pageId: string

test.beforeAll(async () => {
  account = await createAccount("drag")
  session = await signedInCookies(account)
})

// A page per test: opening one takes the edit lock, and a second session on the
// same page gets the takeover prompt, which puts `aria-hidden` on the canvas.
test.beforeEach(async () => {
  pageId = await createPage(account.projectId, {
    title: "Checkout",
    slug: `drag-${randomUUID().slice(0, 8)}`,
    nodes: [
      {
        id: "hero_e2e",
        type: "core.section",
        name: "Hero",
        styles: { desktop: { base: { minHeight: 160 } } },
      },
      {
        id: "footer_e2e",
        type: "core.section",
        name: "Footer",
        styles: { desktop: { base: { minHeight: 160 } } },
      },
    ],
  })
})

test.afterAll(async () => {
  await removeAccount(account)
})

async function open(context: BrowserContext, page: Page): Promise<void> {
  await context.addCookies(session)
  await page.goto(`/projects/${account.projectId}?page=${pageId}`)
  await waitForHydration(page)
  await expect(page.locator(".ck-hero_e2e")).toBeVisible()
}

async function boxes(
  page: Page,
  selector: string,
): Promise<{
  node: { x: number; y: number; width: number; height: number }
  canvas: { x: number; y: number; width: number; height: number }
}> {
  const node = await page.locator(selector).boundingBox()
  const canvas = await page.getByRole("main", { name: "Canvas" }).boundingBox()

  if (node === null || canvas === null) throw new Error(`${selector} has no box.`)

  return { node, canvas }
}

/**
 * Somewhere safe to put the pointer: central across, and on this node down.
 *
 * Refuses a point inside the auto-scroll band. A test that rested a pointer
 * there would be asking the canvas to pan and then asserting against
 * coordinates measured before it did, which does not fail — it flakes, on
 * whichever machine is slow enough that afternoon.
 */
async function aim(page: Page, selector: string, offsetY = 0): Promise<{ x: number; y: number }> {
  const { node, canvas } = await boxes(page, selector)
  const point = { x: canvas.x + canvas.width / 2, y: node.y + offsetY }

  const fromTop = point.y - canvas.y
  const fromBottom = canvas.y + canvas.height - point.y

  if (fromTop < EDGE_ZONE || fromBottom < EDGE_ZONE) {
    throw new Error(
      `${selector} at +${String(offsetY)} is ${String(Math.min(fromTop, fromBottom))}px from the ` +
        `canvas edge, inside its ${String(EDGE_ZONE)}px auto-scroll band. Aim further in.`,
    )
  }

  return point
}

/**
 * Where to take hold of a node, which is not the same question as where to
 * drop one.
 *
 * A drop has to land on a particular band of a particular node, so `aim` takes
 * an offset and the caller means it. A grip only has to be somewhere on the
 * node that the pointer can rest without the canvas moving, so this works one
 * out: the node's middle, pushed clear of the band if the node begins inside
 * it, which the first node on a page always does.
 */
async function grip(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const { node, canvas } = await boxes(page, selector)

  const lowest = canvas.y + EDGE_ZONE + CLEARANCE
  const highest = canvas.y + canvas.height - EDGE_ZONE - CLEARANCE
  const y = Math.min(Math.max(node.y + node.height / 2, lowest), highest)

  if (y < node.y || y > node.y + node.height) {
    throw new Error(
      `${selector} has no point clear of the canvas's ${String(EDGE_ZONE)}px auto-scroll band: ` +
        `it spans ${String(node.y)} to ${String(node.y + node.height)} and the band ends at ` +
        `${String(lowest)}.`,
    )
  }

  return { x: canvas.x + canvas.width / 2, y }
}

test("shows the preview while a node is in the hand, and not after", async ({ context, page }) => {
  await open(context, page)

  const from = await grip(page, ".ck-hero_e2e")
  const preview = page.locator("[data-drag-preview]")

  await expect(preview).toHaveCount(0)

  await startDrag(page, from)
  // Past the 4px threshold, which is what separates a drag from a click that
  // wobbled.
  await page.mouse.move(from.x, from.y + 120, { steps: 10 })

  /*
   * docs/editor-behavior.md § Drag Preview: 80% opacity, a shadow, and 1.02
   * scale. The thing in the user's hand.
   */
  await expect(preview).toBeVisible()
  await expect(preview).toHaveCSS("opacity", "0.8")

  await page.mouse.up()

  await expect(preview).toHaveCount(0)
})

test("changes the cursor while something is being carried", async ({ context, page }) => {
  await open(context, page)

  const surface = page.locator("main#shell-canvas > div").first()
  const from = await grip(page, ".ck-hero_e2e")

  await expect(surface).toHaveCSS("cursor", "default")

  await startDrag(page, from)
  await page.mouse.move(from.x, from.y + 120, { steps: 10 })

  /*
   * docs/ui-guidelines.md § Dragging: "cursor changes appropriately". It did
   * not — the canvas kept the default arrow for the whole gesture, so the only
   * sign a drag was happening was the preview. Reported by somebody using the
   * application as the drag having no icon.
   */
  await expect(surface).toHaveCSS("cursor", "grabbing")

  await page.mouse.up()

  await expect(surface).toHaveCSS("cursor", "default")
})

test("shows where it would land before the pointer is released", async ({ context, page }) => {
  await open(context, page)

  const from = await grip(page, ".ck-hero_e2e")
  // Six pixels inside Footer's top edge: the band that means "before it".
  const onto = await aim(page, ".ck-footer_e2e", 6)

  await startDrag(page, from)
  await page.mouse.move(onto.x, onto.y, { steps: 12 })

  /*
   * Phase 8's first exit criterion: the drop position is always shown before
   * release.
   *
   * `bg-primary` is the insertion line and nothing else. The first version of
   * this matched `div.bg-primary, div.border-primary` — and the selection
   * outline is `border-primary`, so it was green without ever seeing an
   * indicator.
   */
  await expect(page.locator("[data-canvas-overlays] div.bg-primary").first()).toBeVisible()

  await page.mouse.up()
})

test("moves a node into another container, as one undo step", async ({ context, page }) => {
  await open(context, page)

  const from = await grip(page, ".ck-hero_e2e")
  const footer = await page.locator(".ck-footer_e2e").boundingBox()

  if (footer === null) throw new Error("Footer has no box.")

  const onto = await aim(page, ".ck-footer_e2e", footer.height / 2)

  await startDrag(page, from)

  /*
   * The middle of Footer, which means "inside it".
   *
   * A node has three regions: the top and bottom quarters of its height —
   * capped at 12px, so a tall section does not get a 200px edge — mean before
   * and after, and the middle means inside. See `edgeBand` in
   * packages/editor/src/dnd/resolve.ts.
   */
  await page.mouse.move(onto.x, onto.y, { steps: 12 })
  await page.mouse.up()

  await page.getByRole("tab", { name: "Layers" }).click()

  const tree = page.getByRole("tree", { name: "Layers" })

  // The page root is not a row, so a child of it is level 1 and Hero inside
  // Footer is level 2.
  await expect(tree.getByRole("treeitem", { name: /Hero/ })).toHaveAttribute("aria-level", "2")

  /*
   * One drag is one undo. Phase 8's last exit criterion, and the thing a
   * per-pointer-move write would break without anything looking wrong until
   * somebody pressed undo forty times.
   */
  await page.getByRole("button", { name: "Undo", exact: true }).click()

  await expect(tree.getByRole("treeitem", { name: /Hero/ })).toHaveAttribute("aria-level", "1")
})

test("picks a node up with the keyboard and announces where it would land", async ({
  context,
  page,
}) => {
  await open(context, page)

  const from = await grip(page, ".ck-hero_e2e")

  await page.mouse.click(from.x, from.y)

  // By name: the page being edited is rendered inside this landmark and
  // brings live regions of its own, so "the status in the canvas" matches
  // more than one and fails on the ambiguity rather than on the product.
  const announcer = page.getByRole("status", { name: "Selection" })

  await expect(announcer).toHaveText(/Hero/)

  /*
   * `M` picks up, per docs/keyboard-shortcuts.md § Keyboard drag and drop.
   * An unmodified character key, which WCAG 2.1.4 allows only when a shortcut
   * is active on focus — so it is bound in the canvas scope and listed among
   * the enumerated exemptions in reserved.ts.
   */
  await page.keyboard.press("m")

  await expect(announcer).toHaveText(/Hero, (before|after|into)/)

  /*
   * And something to look at. The announcement is a live region, so without
   * this a sighted keyboard user has no sign the mode is on at all — which is
   * how it was reported: "nothing happens".
   */
  await expect(page.getByText(/Moving Hero/)).toBeVisible()
  await expect(page.getByText("cancel")).toBeVisible()

  await page.keyboard.press("ArrowDown")

  // Each candidate position is announced, which is what makes the mode usable
  // without sight of the canvas.
  await expect(announcer).not.toHaveText(/nowhere/)

  await page.keyboard.press("Escape")

  await expect(page.getByText(/Moving Hero/)).toBeHidden()
})
