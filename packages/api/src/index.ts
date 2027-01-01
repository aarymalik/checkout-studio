export { route } from "./middleware/chain"
export type {
  RouteOptions,
  RequestContext,
  HandlerArgs,
  AuthenticatedUser,
} from "./middleware/chain"

export { withErrorHandling } from "./errors/withErrorHandling"

export { completeConnect } from "./services/stripe/connect/complete"
export type {
  CompleteConnectInput,
  CompleteConnectOptions,
  ConnectRefusal,
  ConnectResult,
} from "./services/stripe/connect/complete"

export { createIntent } from "./services/stripe/intents/create"
export { retrieveIntent } from "./services/stripe/intents/retrieve"
export { listCharges } from "./services/stripe/charges/list"
export type { ChargeListing, ChargeWindow, ListedCharge } from "./services/stripe/charges/list"

export { paymentIntentIn } from "./services/stripe/webhooks/handlers/paymentIntentIn"
export { compare } from "./services/stripe/reconciliation/compare"
export type { Comparison, UnmatchedCharge } from "./services/stripe/reconciliation/compare"
export { attributeCharges } from "./services/stripe/reconciliation/attribute"
export type { Attribution } from "./services/stripe/reconciliation/attribute"
export { reconcileAccount } from "./services/stripe/reconciliation/account"
export { sweepAccounts } from "./services/stripe/reconciliation/sweep"
export type { SweepRun, SweepSummary } from "./services/stripe/reconciliation/sweep"
export type { AccountRun, ReconciledAccount } from "./services/stripe/reconciliation/account"
export { retrieveCharge } from "./services/stripe/charges/retrieve"
export { retrieveDispute } from "./services/stripe/disputes/retrieve"
export { createRefund } from "./services/stripe/refunds/create"
export { verifyPayment } from "./services/stripe/orders/verify"
export { listNotifications } from "./services/notifications/list"
export { markNotificationsRead } from "./services/notifications/read"
export { assembleDisputeEvidence } from "./services/orders/evidence"
export { refundOrder } from "./services/orders/refund"
export { disputeRaisedEmail } from "./services/orders/messages"
export type {
  ExpectedPayment,
  PaymentCheck,
  PaymentMismatch,
  PricedCart,
} from "./services/stripe/orders/verify"
export type { RetrievedIntent } from "./services/stripe/intents/retrieve"
export type { RetrievedCharge } from "./services/stripe/charges/retrieve"
export type { RetrievedDispute } from "./services/stripe/disputes/retrieve"
export type { NotificationList } from "./services/notifications/list"
export type { ReadOutcome } from "./services/notifications/read"
export type { EvidenceOutcome } from "./services/orders/evidence"
export type { RefundOptions, RefundOutcome, RefundRequest } from "./services/orders/refund"
export type { DisputeRaisedFacts } from "./services/orders/messages"
export type {
  CreateRefundInput,
  CreatedRefund,
  RefundReason,
} from "./services/stripe/refunds/create"
export type { CreateIntentInput, CreatedIntent } from "./services/stripe/intents/create"

export { handleAccountUpdated } from "./services/stripe/webhooks/handlers/account"
export { handleChargeRefunded } from "./services/stripe/webhooks/handlers/charge"
export type { ChargeHandlerOptions } from "./services/stripe/webhooks/handlers/charge"
export { handleChargeDispute } from "./services/stripe/webhooks/handlers/dispute"
export type { DisputeHandlerOptions } from "./services/stripe/webhooks/handlers/dispute"
export {
  handlePaymentCanceled,
  handlePaymentFailed,
  handlePaymentRequiresAction,
  handlePaymentSucceeded,
} from "./services/stripe/webhooks/handlers/paymentIntent"
export type { PaymentHandlerOptions } from "./services/stripe/webhooks/handlers/paymentIntent"
export type { AccountSyncOptions } from "./services/stripe/webhooks/handlers/account"
export { dispatch } from "./services/stripe/webhooks/dispatch"
export type {
  DispatchOutcome,
  WebhookHandler,
  WebhookHandlers,
} from "./services/stripe/webhooks/dispatch"
export { retryFailedWebhooks } from "./services/stripe/webhooks/retry"
export type { RetryRun, RetrySummary } from "./services/stripe/webhooks/retry"
export { readEvent } from "./services/stripe/webhooks/event"
export type { EventOutcome, EventRefusal, StripeEvent } from "./services/stripe/webhooks/event"
export { SIGNATURE_TOLERANCE_SECONDS, verifySignature } from "./services/stripe/webhooks/signature"
export type {
  SignatureCheck,
  SignatureRefusal,
  SignedDelivery,
} from "./services/stripe/webhooks/signature"

export { stripeCall } from "./services/stripe/client"
export type { StripeCall, StripeOutcome } from "./services/stripe/client"
export { exchangeCode, fetchAccount } from "./services/stripe/connect/exchange"
export type { ConnectedAccount } from "./services/stripe/connect/exchange"

export { authorizeUrl, connectRedirectUri } from "./services/stripe/connect/authorize"
export type { AuthorizeOptions } from "./services/stripe/connect/authorize"
export { startConnect } from "./services/stripe/connect/start"
export type { ConnectStart, ConnectStartOptions } from "./services/stripe/connect/start"

export { STATE_TTL_SECONDS, consumeState, issueState } from "./services/stripe/connect/state"
export type { ConnectFlow } from "./services/stripe/connect/state"

export { buildQuote, QUOTE_LIFETIME_MS } from "./services/stripe/pricing/quote"
export type { QuoteInputs, QuoteOutcome, UnsignedQuote } from "./services/stripe/pricing/quote"
export { recomputeQuote } from "./services/stripe/pricing/recompute"
export type {
  RecomputeInput,
  RecomputeRefusal,
  RecomputeResult,
} from "./services/stripe/pricing/recompute"
export { hasExpired, signQuote, verifyQuote } from "./services/stripe/pricing/sign"
export type { QuoteIdentity } from "./services/stripe/pricing/sign"

export {
  authenticate,
  authenticateToken,
  optionalAuthentication,
  readSessionCookie,
} from "./middleware/auth"
export type { AuthenticatedSession } from "./middleware/auth"

export {
  MAXIMUM_LENGTH as PASSWORD_MAXIMUM_LENGTH,
  MINIMUM_LENGTH as PASSWORD_MINIMUM_LENGTH,
  checkPassword,
  hashPassword,
  verifyAgainstNothing,
  verifyPassword,
} from "./services/auth/password"
export type { PasswordProblem } from "./services/auth/password"

export {
  TOKEN_LIFETIME,
  expiryFor,
  generateToken,
  hashToken,
  secretsMatch,
} from "./services/auth/tokens"

export {
  SESSION_COOKIE,
  SESSION_LIFETIME,
  clearedSessionCookie,
  createSession,
  endOtherSessions,
  endSession,
  listSessions,
  resolveSession,
  serializeCookie,
  sessionCookie,
  touchSession,
} from "./services/auth/session"
export type { IssuedSession, SessionIdentity, SessionOrigin } from "./services/auth/session"
export { success, failure, toResponse } from "./errors/response"

export {
  resolveEntitlements,
  invalidateEntitlements,
  assertCan,
  BILLABLE_ACTIONS,
} from "./services/billing/entitlements"
export type {
  Entitlements,
  BillableAction,
  Restrictions,
  AssertOptions,
} from "./services/billing/entitlements"

export { PLANS, PLAN_IDS, suggestPlan } from "./services/billing/plans"
export type { Plan, PlanId, PlanLimits, PlanFeatures, Limit } from "./services/billing/plans"

export {
  changePassword,
  requestPasswordReset,
  resetPassword,
  signIn,
  signUp,
  verifyEmail,
} from "./services/auth/accounts"
export type { AuthDependencies, SignInResult } from "./services/auth/accounts"

export { loggingSender, recordingSender, resendSender, senderFor } from "./services/auth/email"
export type { EmailSender, Message } from "./services/auth/email"

export {
  SESSION_HEARTBEAT_SECONDS,
  sessionKey,
  SESSION_TTL_SECONDS,
  claim,
  current as currentEditSession,
  heartbeat,
  release,
  takeover,
} from "./services/pages/session"
export type { ClaimResult, EditSession } from "./services/pages/session"

export {
  createPage,
  deletePage,
  documentFor,
  duplicatePage,
  listPages,
  renamePage,
  setPageSlug,
} from "./services/pages/pages"
export type { DuplicateOutcome, PageSummary, SlugOutcome } from "./services/pages/pages"

export { readDraft, saveDraft } from "./services/pages/draft"

export { projectSymbols } from "./services/pages/symbols"
export { resolveTheme, saveTheme } from "./services/pages/theme"

export { listTemplates, templateQuery } from "./services/templates/library"
export { publishPage } from "./services/publishing/publish"
export type { PublishInput, PublishOutcome } from "./services/publishing/publish"
export {
  addDomain,
  listDomains,
  recordFor,
  removeDomain,
  verifyDomain,
} from "./services/publishing/domains"
export type {
  DnsRecord,
  DomainAddition,
  DomainVerification,
  TxtResolver,
} from "./services/publishing/domains"

export {
  issuePreview,
  listPreviews,
  redeemPreview,
  revokePreview,
} from "./services/publishing/preview"
export type {
  IssueInput,
  IssuedPreview,
  PreviewIssue,
  PreviewRevocation,
} from "./services/publishing/preview"
export { snapshotPage } from "./services/publishing/snapshot"
export type { SnapshotInput, SnapshotOutcome } from "./services/publishing/snapshot"
export { rollbackPage } from "./services/publishing/rollback"
export type { RollbackInput, RollbackOutcome } from "./services/publishing/rollback"
export { restoreRevision } from "./services/publishing/restore"
export type { RestoreInput, RestoreOutcome } from "./services/publishing/restore"
export { unpublishPage } from "./services/publishing/unpublish"
export type { UnpublishOutcome } from "./services/publishing/unpublish"
export { validateForPublish } from "./services/publishing/validate"
export type { PublishCheck } from "./services/publishing/validate"

export { listOrigins, registerOrigin, removeOrigin } from "./services/embed/origins"
export type { OriginRegistration } from "./services/embed/origins"

export { installTemplate } from "./services/templates/install"
export type { InstallOutcome } from "./services/templates/install"
export type { Library } from "./services/templates/library"

export { acceptUpload } from "./services/assets/accept"
export type {
  AcceptInput,
  AcceptResult,
  AcceptedUpload,
  RefusedUpload,
} from "./services/assets/accept"
export { MAX_PIXELS, openRaster, rasterEncoder, reencodeRaster } from "./services/assets/raster"
export type {
  RasterEncoder,
  RasterRefusal,
  RasterRefused,
  RasterReencoded,
  RasterResult,
  RasterSource,
  RasterSourceResult,
} from "./services/assets/raster"
export { masterKey, renditionKey } from "./services/assets/keys"
export { libraryAsset } from "./services/assets/library"
export { assetResolver, assetUrls } from "./services/assets/urls"
export type { LibraryAsset } from "./services/assets/library"
export { fileStore, recordingStore, s3Store } from "./services/assets/store"
export { optimizeAsset, storeUpload, uploadRefusalError } from "./services/assets/upload"
export { deleteAsset } from "./services/assets/delete"
export { FOLDER_NAME_MAXIMUM, fileAsset, foldersOf } from "./services/assets/folders"
export type { FolderResult } from "./services/assets/folders"
export type { AssetDeletion } from "./services/assets/delete"
export type { UploadRequest, UploadResult, UploadStored } from "./services/assets/upload"
export type { ObjectStore, S3Config, StoredObject } from "./services/assets/store"
export { deriveRenditions } from "./services/assets/renditions"
export type { Rendition, RenditionsResult } from "./services/assets/renditions"
export { sanitizeSvg } from "./services/assets/svg"
export type { SvgRefusal, SvgResult } from "./services/assets/svg"

export { resolveConflict } from "./services/pages/resolve"
export type { Resolution, ResolveResult } from "./services/pages/resolve"
export type { DraftWriteResult } from "./services/pages/draft"

export { SESSION_GRACE, TOKEN_GRACE, sweepExpired } from "./services/auth/sweep"
export type { SweepResult } from "./services/auth/sweep"
