import "server-only"

import { assetResolver, projectSymbols, redeemPreview, resolveTheme } from "@checkout-studio/api"
import { assetRepository, previewRepository, publishedRepository } from "@checkout-studio/database"
import type { PublishedPage } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"
import {
  assetReferences,
  checkoutTheme,
  parseDocument,
  defaultTheme,
  readSymbolSnapshot,
} from "@checkout-studio/schema"
import type { CheckoutSchema, CheckoutTheme } from "@checkout-studio/schema"
import { prepare } from "@checkout-studio/renderer"
import type { AssetUrls } from "@checkout-studio/plugin-sdk"

import { getEnv } from "./env"
import { registry } from "./registry"

/**
 * The fallback chain.
 *
 * ```
 * the published revision
 *      ↓ will not render
 * the last revision that did
 *      ↓ will not render either
 * nothing — the route shows a branded page
 * ```
 *
 * It lives here rather than in the renderer because only the application knows
 * what a revision is. The renderer has no database, and giving it one would put
 * server code inside the package that ships to a customer's browser.
 *
 * A published checkout must always render. The chain is what keeps that promise
 * when a revision turns out to be unreadable — which should not happen, since
 * publishing validates, but "should not happen" is not a plan for somebody's
 * checkout page.
 *
 * See docs/error-handling.md § Renderer Error Handling.
 */

/** A revision that parsed, before its assets have been looked up. */
export interface ReadRevision {
  document: CheckoutSchema
  theme: CheckoutTheme
  title: string
  revisionId: string
  /** True when the published revision failed and an older one is being served. */
  degraded: boolean
}

export interface ResolvedPage extends ReadRevision {
  /**
   * Which page this is, from the record rather than from the snapshot.
   *
   * The document carries a `pageId` of its own and it should be the same
   * one, but a snapshot is a copy written at publish time and the endpoint a
   * customer's browser asks for a price is addressed by this. Taking it from
   * the row means the two cannot drift.
   */
  pageId: string
  /** Whose page it is, which is how its Stripe connection is found. */
  projectId: string
  /**
   * The URLs for the assets this page names.
   *
   * Resolved before rendering because the renderer walks the tree
   * synchronously — it has to, to be a server component that ships no
   * JavaScript — so an asset that had to be fetched mid-walk could not be.
   */
  resolveAsset: (assetId: string) => AssetUrls | null
}

/** A revision, parsed and prepared, or null when it will not render. */
function readRevision(revision: PublishedPage): ReadRevision | null {
  const theme = checkoutTheme.safeParse(revision.theme)

  // A theme that does not parse is recoverable in a way a document is not: the
  // page still has its structure, and the default theme renders it plainly
  // rather than not at all.
  const resolved = theme.success ? theme.data : defaultTheme

  if (!theme.success) {
    logger.warn("renderer.revision.theme_invalid", {
      revisionId: revision.revisionId,
      pageId: revision.pageId,
      issues: theme.error.issues.length,
    })
  }

  /*
   * The revision's own symbols, not the project's current ones. That is the
   * whole of "editing a symbol never changes a live page": what renders is
   * what was snapshotted when this revision was made.
   */
  const snapshot = readSymbolSnapshot(revision.symbols)

  if (snapshot.skipped.length > 0) {
    logger.warn("renderer.revision.symbol_unreadable", {
      revisionId: revision.revisionId,
      pageId: revision.pageId,
      symbolIds: snapshot.skipped,
    })
  }

  const prepared = prepare(revision.schema, {
    registry,
    theme: resolved,
    symbols: snapshot.symbols,
  })

  if (!prepared.ok) {
    logger.error("renderer.revision.unreadable", {
      revisionId: revision.revisionId,
      pageId: revision.pageId,
      code: prepared.code,
      reason: prepared.message,
    })

    return null
  }

  for (const warning of prepared.warnings) {
    logger.warn("renderer.revision.warning", {
      revisionId: revision.revisionId,
      code: warning.code,
      message: warning.message,
    })
  }

  return {
    document: prepared.document,
    theme: resolved,
    title: revision.title,
    revisionId: revision.revisionId,
    degraded: false,
  }
}

/**
 * The resolver for one revision's assets.
 *
 * Only the ones the document names, loaded in one query — a project may hold a
 * thousand and a page may use three. Scoped to the revision's own project, so
 * a document cannot name a file belonging to another merchant.
 *
 * An id that resolves to nothing is reported by the renderer as
 * `asset-missing`, which is what an asset deleted after a page referenced it
 * should look like: a page that renders, minus one image.
 */
async function resolverFor(page: PublishedPage, document: CheckoutSchema) {
  const assets = await assetRepository.findForProject(page.projectId, assetReferences(document))

  return assetResolver(assets, getEnv().ASSET_BASE_URL)
}

/** The page serving `hostname/slug`, following the fallback chain. */
export async function resolvePage(hostname: string, slug: string): Promise<ResolvedPage | null> {
  return resolve(await publishedRepository.findByHostAndSlug(hostname, slug))
}

/**
 * The page an embed is for, by its own id, following the same chain.
 *
 * An embed is the same published revision reached a different way, so it
 * gets the same fallback: a customer looking at a checkout inside somebody's
 * storefront has exactly as much claim to a working page as one who came by
 * URL. Sharing the walk is what keeps that true — two copies would drift,
 * and the copy that stopped falling back would be the one nobody tested.
 */
export async function resolveEmbed(pageId: string): Promise<ResolvedPage | null> {
  return resolve(await publishedRepository.findPublishedById(pageId))
}

/**
 * The revision a page actually serves, and the record it came from.
 *
 * The walk itself, with no assets attached. Pricing needs the revision and
 * not a single image, and looking the assets up would be a database query on
 * every change to a cart — so the chain is chosen here once and the two
 * callers take what they need.
 */
async function chooseRevision(
  published: PublishedPage | null,
): Promise<{ source: PublishedPage; revision: ReadRevision } | null> {
  if (published === null) return null

  const current = readRevision(published)

  if (current !== null) return { source: published, revision: current }

  const previous = await publishedRepository.previousRevision(
    published.pageId,
    published.revisionId,
  )

  if (previous === null) return null

  const fallback = readRevision(previous)

  if (fallback === null) return null

  return { source: previous, revision: { ...fallback, degraded: true } }
}

async function resolve(published: PublishedPage | null): Promise<ResolvedPage | null> {
  const chosen = await chooseRevision(published)

  if (chosen === null) return null

  /*
   * The serving revision's own assets, which for a fallback are the older
   * revision's rather than the failed one's. A revision is a snapshot and
   * may name a different set.
   */
  return {
    ...chosen.revision,
    pageId: chosen.source.pageId,
    projectId: chosen.source.projectId,
    resolveAsset: await resolverFor(chosen.source, chosen.revision.document),
  }
}

/** A revision to price against, and who it belongs to. */
export interface RevisionToPrice extends ReadRevision {
  projectId: string
  pageId: string
}

/**
 * The revision a page serves, for pricing it.
 *
 * The same chain a customer's page followed, so a quote is for the document
 * in front of them — including when that is the fallback, which is the case
 * the spec's `revisionId` on a quote request exists for. Taking the walk
 * rather than the client's word for it is what stops somebody naming an
 * older revision and being quoted its prices.
 */
export async function resolveRevisionToPrice(pageId: string): Promise<RevisionToPrice | null> {
  const chosen = await chooseRevision(await publishedRepository.findPublishedById(pageId))

  if (chosen === null) return null

  return { ...chosen.revision, projectId: chosen.source.projectId, pageId: chosen.source.pageId }
}

/**
 * The draft a preview link shows, or null.
 *
 * Not a revision, which is what makes this a different walk rather than a
 * parameter on the one above. A draft has no snapshot of anything: its
 * theme is the project's as it stands this second and its symbols are the
 * project's current definitions, which is the point — somebody sharing a
 * preview is sharing what they are working on, including the colour they
 * changed a minute ago.
 *
 * That is also why a preview is never cached. A published page is
 * immutable at a revision; this is whatever the draft is now.
 *
 * Null covers a link that does not work and a page that went away
 * underneath one, because the answer to somebody holding a dead link is
 * the same in both.
 */
export async function resolvePreview(token: string): Promise<ResolvedPage | null> {
  const pageId = await redeemPreview(token)

  if (pageId === null) return null

  const page = await previewRepository.draftFor(pageId)

  if (page === null) return null

  const parsed = parseDocument(page.draftSchema)

  if (!parsed.ok) {
    logger.warn("renderer.preview.unreadable", { pageId, problems: parsed.errors.length })

    return null
  }

  /*
   * Resolved live rather than read from a snapshot, for the reason above:
   * a preview is the work in progress, theme and symbols included.
   */
  const [theme, symbols] = await Promise.all([
    resolveTheme(page.projectId, parsed.document.theme),
    projectSymbols(page.projectId, parsed.document),
  ])

  /*
   * A map, which is what `prepare` takes. The snapshot a revision carries
   * is read into one by `readSymbolSnapshot`; this one is built from live
   * rows, so the conversion happens here instead.
   */
  const prepared = prepare(parsed.document, {
    registry,
    theme,
    symbols: new Map(Object.entries(symbols)),
  })

  if (!prepared.ok) {
    logger.warn("renderer.preview.unpreparable", { pageId, code: prepared.code })

    return null
  }

  const assets = await assetRepository.findForProject(
    page.projectId,
    assetReferences(prepared.document),
  )

  return {
    document: prepared.document,
    theme,
    title: page.title,
    pageId,
    projectId: page.projectId,
    /* A draft is not a revision and has no id; the page's stands in for logs. */
    revisionId: pageId,
    degraded: false,
    resolveAsset: assetResolver(assets, getEnv().ASSET_BASE_URL),
  }
}
