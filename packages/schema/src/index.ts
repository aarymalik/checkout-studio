/**
 * @checkout-studio/schema — the checkout document and its operations.
 *
 * The one language the editor and the renderer share. Pure: no React, no DOM,
 * no server, and no knowledge of what a component is. Every rule specific to a
 * component arrives through a registry.
 *
 * See docs/schema.md.
 */

export { assetReferences, assetReferrers, rewriteAssetReferences } from "./asset/references"

export {
  RENDITION_FORMATS,
  RENDITION_MIME_TYPES,
  RENDITION_SIZES,
  RENDITION_WIDTHS,
  assetRendition,
  assetRenditions,
} from "./asset/renditions"
export type { AssetRendition, RenditionFormat, RenditionSize } from "./asset/renditions"

export {
  BREAKPOINTS,
  COLOR_MODES,
  RATE_SCALE,
  STATES,
  UNSUPPORTED_TYPE,
  checkoutSchema,
  colorMode,
  node as nodeSchema,
  shippingSettings,
  taxSettings,
  typeId,
} from "./document/schema"
export type {
  Animation,
  AssetReference,
  Breakpoint,
  CheckoutSchema,
  CheckoutSchemaInput,
  ColorMode,
  Node,
  NodeMetadata,
  PageSettings,
  PropValue,
  ResponsiveStyles,
  ShippingMethodSetting,
  ShippingSettings,
  StateStyles,
  StyleProperties,
  StyleState,
  TaxSettings,
  ThemeReference,
  TrackingIntegration,
  VariableDefinition,
  VariableReference,
  Visibility,
  VisibilityCondition,
} from "./document/schema"

export { CURRENT_VERSION, ROOT_TYPE, createDocument, rehome } from "./document/create"

export { createId, prefixFor } from "./document/ids"
export type { RandomSource } from "./document/ids"

export { parseDocument, validate, validateReferences } from "./document/validate"
export type {
  ComponentValidator,
  ProblemCode,
  SchemaProblem,
  ValidateOptions,
  ValidationResult,
} from "./document/validate"

export { canonicalJson, canonicalText, equivalent, normalize } from "./document/normalize"
export { diff, summarize, unchanged } from "./document/diff"
export type { DocumentDiff } from "./document/diff"
export { deserialize, serialize } from "./document/serialize"
export type { DeserializeOptions, DeserializeResult } from "./document/serialize"

export { MigrationError, MigrationRegistry, compareVersions } from "./migrate/registry"
export type { Migration } from "./migrate/registry"
export { canMigrate, migrate } from "./migrate/migrate"
export type { MigrationOutcome } from "./migrate/migrate"

export { createNode, extract, regenerateIds } from "./tree/fragment"
export {
  SYMBOL_INSTANCE_TYPE,
  detachSymbol,
  expandSymbols,
  readSymbolSnapshot,
  symbolReferences,
} from "./tree/symbols"
export type { Expansion, SnapshotRead, UnexpandedInstance } from "./tree/symbols"
export type { Fragment } from "./tree/fragment"

export { ancestors, collect, isDescendant, siblings, subtreeIds, traverse } from "./tree/traverse"
export type { VisitContext } from "./tree/traverse"

export {
  duplicate,
  insert,
  move,
  moveRefusal,
  remove,
  unwrap,
  update,
  wrap,
} from "./tree/operations"
export type {
  DuplicateResult,
  TreeErrorCode,
  TreeFailure,
  TreeOptions,
  TreeResult,
} from "./tree/operations"

export {
  DEFAULT_THEME_ID,
  MAX_INHERITANCE_DEPTH,
  TYPE_SCALE_STEPS,
  checkoutTheme,
  clearManual,
  componentThemeSlot,
  defaultTheme,
  MONO_STACK,
  SANS_STACK,
  SERIF_STACK,
  SYSTEM_FAMILIES,
  flatten,
  fontDefinition,
  isColor,
  isDuration,
  isEasing,
  isFontFamily,
  isLength,
  isSafeCssValue,
  isManual,
  isShadow,
  isTokenReference,
  markManual,
  mergeDeep,
  storedTheme,
  themeColors,
  themeDarkOverrides,
  themeGroups,
  themeMetadata,
  themeMotion,
  themeRadius,
  themeShadows,
  themeSpacing,
  themeTypography,
  themeVersion,
  tokenPath,
  tokenReferences,
  typeScale,
  typeStyle,
  unknownManualPaths,
  validateTheme,
} from "./theme"
export type {
  CheckoutTheme,
  CheckoutThemeInput,
  ComponentThemeSlot,
  FontDefinition,
  FontSource,
  InheritErrorCode,
  InheritFailure,
  InheritResult,
  InheritSuccess,
  StoredTheme,
  SystemFamily,
  ThemeColors,
  ThemeDarkOverrides,
  ThemeGroups,
  ThemeMetadata,
  ThemeMotion,
  ThemeProblem,
  ThemeRadius,
  ThemeShadows,
  ThemeSpacing,
  ThemeTypography,
  TypeScale,
  TypeScaleStep,
  TypeStyle,
} from "./theme"
