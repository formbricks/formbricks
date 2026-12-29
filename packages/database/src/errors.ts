import { PrismaErrorType } from "../types/error";
import { Prisma } from "./prisma";
import type { PrismaClientKnownRequestError } from "./prisma";

/**
 * Type guard for Prisma "known request" errors, optionally narrowed to one of the given error codes.
 * Returns a type predicate so callers can read `error.code`/`error.meta` after the check.
 *
 * Note: the predicate uses the named `PrismaClientKnownRequestError` type (not the namespaced
 * `Prisma.PrismaClientKnownRequestError`, which resolves to `any` in type position and would
 * collapse the negative branch of the guard to `never`).
 */
export const isPrismaKnownRequestError = (
  error: unknown,
  ...codes: PrismaErrorType[]
): error is PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  (codes.length === 0 || codes.some((code) => hasPrismaErrorCode(error, code)));

/**
 * Whether a Prisma known request error carries one of the given codes. Prisma types `error.code` as a
 * plain string, so it is looked up among the enum members' values rather than compared with one.
 */
export function hasPrismaErrorCode(
  error: PrismaClientKnownRequestError,
  code: PrismaErrorType,
  ...moreCodes: PrismaErrorType[]
): boolean {
  const expected: readonly string[] = [code, ...moreCodes];
  return expected.includes(error.code);
}

/** Type guard for a Prisma unique-constraint violation (P2002). */
export const isUniqueConstraintError = (error: unknown): error is PrismaClientKnownRequestError =>
  isPrismaKnownRequestError(error, PrismaErrorType.UniqueConstraintViolation);

/** Type guard for a Prisma foreign-key-constraint violation (P2003). */
export const isForeignKeyConstraintError = (error: unknown): error is PrismaClientKnownRequestError =>
  isPrismaKnownRequestError(error, PrismaErrorType.ForeignKeyConstraintViolation);

/**
 * For a P2025 on a nested connect, Prisma 7 names the missing model in `model`.
 * `modelName` is the write target. Only return schema names, never arbitrary error text.
 */
export const getMissingRelatedModel = (error: PrismaClientKnownRequestError): string | undefined =>
  Object.values(Prisma.ModelName).find((model) => model === error.meta?.model);

/**
 * Every string in a Prisma error `meta`, nested ones included. Prisma 7's driver adapters
 * (`@prisma/adapter-pg`) nest the real constraint name under `meta.driverAdapterError.cause`
 * (`constraint.index`, `originalMessage`), so a shallow scan of `Object.values(meta)` would only see
 * `modelName` and miss it.
 */
const collectMetaStrings = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(collectMetaStrings);
  }
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(collectMetaStrings);
  }
  return [];
};

/**
 * Whether the error's `meta` contains every needle as a substring, wherever the engine or adapter put
 * it. Use it to match a violated constraint by name, or by a column set where only columns are
 * reported, without hard-coding where the nesting lands (`meta` is not public Prisma API, prisma#28953).
 *
 * Reads the whole `meta`, `originalMessage` included, which can carry offending values: match on it,
 * never log or return it.
 */
export const prismaErrorMetaIncludes = (
  error: PrismaClientKnownRequestError,
  needle: string,
  ...moreNeedles: string[]
): boolean => {
  const haystack = collectMetaStrings(error.meta).join(" ");
  return [needle, ...moreNeedles].every((each) => haystack.includes(each));
};

/** The fields used to classify transient pg errors; the adapter's raw details can contain PII. */
type TPostgresErrorCause = { kind?: unknown; originalCode?: unknown; originalMessage?: unknown };

const postgresErrorCauseOf = (error: unknown): TPostgresErrorCause | undefined => {
  // Prisma 7.10 wraps the adapter cause in P2010 for raw SQL and P2039 for model operations.
  if (isPrismaKnownRequestError(error)) {
    const meta = error.meta as { driverAdapterError?: { cause?: TPostgresErrorCause } } | undefined;
    if (meta?.driverAdapterError?.cause) return meta.driverAdapterError.cause;
  }
  if (!(error instanceof Error) || typeof error.cause !== "object" || error.cause === null) return undefined;
  return error.cause;
};

/** A server-side timeout cancels the statement and aborts its transaction. */
export const getPostgresTimeoutReason = (
  error: unknown
): "lock_timeout" | "statement_timeout" | undefined => {
  const cause = postgresErrorCauseOf(error);
  if (cause?.originalCode === "55P03") return "lock_timeout";
  if (
    cause?.originalCode === "57014" &&
    typeof cause.originalMessage === "string" &&
    /statement timeout/i.test(cause.originalMessage)
  ) {
    return "statement_timeout";
  }
  return undefined;
};

/** SQLSTATEs Postgres aborts a transaction with when it clashed with a concurrent one. */
const CONFLICT_SQLSTATES = new Set(["40001", "40P01"]);

/**
 * True for a transaction the database aborted over a clash with a concurrent one, which is safe to
 * run again: a `Serializable` write conflict or a deadlock. Prisma reports both as P2034 on an
 * interactive transaction. The pg adapter can also report the conflict via its own cause, directly
 * or nested in Prisma's P2010 raw-query error, or surface a deadlock as a plain error whose message carries
 * "deadlock detected" or SQLSTATE 40P01 (the shape seen in Sentry for ENG-2038).
 */
export const isTransactionConflictError = (error: unknown): boolean => {
  if (isPrismaKnownRequestError(error, PrismaErrorType.TransactionConflict)) {
    return true;
  }
  const cause = postgresErrorCauseOf(error);
  if (
    cause?.kind === "TransactionWriteConflict" ||
    (typeof cause?.originalCode === "string" && CONFLICT_SQLSTATES.has(cause.originalCode))
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /deadlock detected/i.test(message) || message.includes("40P01");
};

const DEFAULT_MAX_TRANSACTION_ATTEMPTS = 3;
const TRANSACTION_RETRY_BACKOFF_MS = 25;

/**
 * Runs `operation` again when it fails with a transaction conflict, `maxAttempts` times in total, with
 * a short linear backoff so the retries do not re-collide in lockstep. Any other error, and the last
 * conflict, propagate unchanged.
 *
 * A conflict aborts the whole transaction, so wrap the `prisma.$transaction(...)` call itself and keep
 * the operation idempotent: every attempt re-reads and re-writes from scratch.
 */
export const retryOnTransactionConflict = async <T>(
  operation: () => Promise<T>,
  { maxAttempts = DEFAULT_MAX_TRANSACTION_ATTEMPTS }: { maxAttempts?: number } = {}
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxAttempts || !isTransactionConflictError(error)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * TRANSACTION_RETRY_BACKOFF_MS));
    }
  }
};

/**
 * Strips one symmetric pair of double quotes from a column name.
 *
 * Before 7.10, `@prisma/adapter-pg` derived the column list by regex-scraping the Postgres error
 * DETAIL (`Key ("surveyId", "singleUseId")=(…)`) and never unquoted it; 7.10+ only does so when
 * Postgres reports no constraint name. Postgres quotes any identifier
 * `quote_identifier()` does not consider safe to leave bare — not all-lowercase, starting with a
 * digit, containing anything outside `[a-z0-9_]`, or colliding with a keyword — so `singleUseId`
 * arrives as `"singleUseId"` while `token_hash` arrives bare. (`quote_all_identifiers = on` quotes
 * everything, which this also handles.)
 *
 * Only a matched outer pair is removed, so already-bare names pass through byte-identical. Applied
 * to the legacy `meta.target` shape too: that engine does not quote, but running both branches
 * through the same normaliser keeps the two interchangeable for callers and tests.
 */
const unquoteIdentifier = (field: string): string =>
  field.length >= 2 && field.startsWith('"') && field.endsWith('"') ? field.slice(1, -1) : field;

const toColumnNames = (fields: unknown[]): string[] =>
  fields.filter((field): field is string => typeof field === "string").map(unquoteIdentifier);

/**
 * Database columns of the unique indexes whose name Prisma's default rule cannot round-trip:
 * composite or non-`id` primary keys, columns containing `_`, names Postgres truncated to 63 bytes,
 * and hand-written partial indexes whose name describes their predicate. Every other unique index is named `${table}_${column1}_…_${columnN}_key` and is parsed by
 * `columnsFromIndexName`. `prisma-error-shapes.integration.test.ts` checks this against every unique
 * index in the live schema, so an index added without an entry here fails CI instead of silently
 * resolving to the wrong columns.
 */
const UNIQUE_INDEX_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  // Partial (`WHERE "status" IN ('queued', 'running')`): the `active` suffix names the predicate.
  AttachmentExport_surveyId_requestedById_active_key: ["surveyId", "requestedById"],
  AuthzedProjectionScopeState_pkey: ["scope"],
  BrandKitRetainedFile_pkey: ["storageKey", "brandKitId"],
  BrandKitWorkspace_pkey: ["brandKitId", "workspaceId"],
  CreativeDailyPageStat_pkey: ["creativeId", "date", "page"],
  CreativeDailyStat_pkey: ["creativeId", "date", "deviceType"],
  CreativeLanguage_pkey: ["languageId", "creativeId"],
  DashboardPageTeam_pkey: ["pageId", "teamId"],
  // Partial (`WHERE "isSurveyLink"`): `survey_link` names the predicate, not a column.
  Distribution_surveyId_survey_link_key: ["surveyId"],
  FeedbackDirectoryWorkspace_pkey: ["feedbackDirectoryId", "workspaceId"],
  FeedbackSourceFieldMapping_workspaceId_feedbackSourceId_sourceF: [
    "workspaceId",
    "feedback_source_id",
    "source_field_id",
    "target_field_id",
  ],
  FeedbackSourceFormbricksMapping_workspaceId_feedbackSourceId_su: [
    "workspaceId",
    "feedback_source_id",
    "surveyId",
    "elementId",
  ],
  FeedbackSourceSurveyScope_pkey: ["workspaceId", "feedback_source_id", "surveyId"],
  InviteAttributeValue_inviteId_attributeKeyId_normalizedValu_key: [
    "inviteId",
    "attributeKeyId",
    "normalizedValue",
  ],
  KnowledgeGraph_one_default: ["organizationId"],
  KnowledgeGraphRevision_pkey: ["graphId", "revision"],
  McpGrantOrganization_pkey: ["grantId", "organizationId"],
  McpGrantWorkspace_pkey: ["grantId", "workspaceId"],
  Membership_pkey: ["userId", "organizationId"],
  OnlineUpgradeState_pkey: ["release"],
  OrganizationBilling_pkey: ["organization_id"],
  OrganizationBilling_stripe_customer_id_key: ["stripe_customer_id"],
  OrganizationSetupCheckout_pkey: ["checkout_session_id"],
  PasswordResetToken_token_hash_key: ["token_hash"],
  ResponseQuotaLink_pkey: ["responseId", "quotaId"],
  // Partial (`WHERE "revokedAt" IS NULL`): the `active` suffix names the predicate, not a column.
  RetentionExemption_surveyId_entity_active_key: ["surveyId", "entity"],
  RetentionSurveyRestore_pkey: ["surveyId"],
  SurveyLanguage_pkey: ["languageId", "surveyId"],
  SurveyPreviewLink_pkey: ["surveyId"],
  SurveyTeamCollaborator_pkey: ["surveyId", "teamId"],
  SurveyUserCollaborator_pkey: ["surveyId", "userId"],
  TagsOnResponses_pkey: ["responseId", "tagId"],
  TaxonomyContextDelivery_pkey: ["feedbackDirectoryId"],
  TeamDashboard_pkey: ["teamId", "dashboardId"],
  TeamUser_pkey: ["teamId", "userId"],
  WorkspaceTeam_pkey: ["workspaceId", "teamId"],
};

const columnsFromIndexName = (index: string, table: unknown): string[] => {
  // Own properties only: a constraint named after an Object.prototype member must not resolve to it.
  if (Object.hasOwn(UNIQUE_INDEX_COLUMNS, index)) return [...UNIQUE_INDEX_COLUMNS[index]];
  if (typeof table !== "string") return [];
  if (index === `${table}_pkey`) return ["id"];

  const prefix = `${table}_`;
  const suffix = "_key";
  if (!index.startsWith(prefix) || !index.endsWith(suffix)) return [];

  const columns = index.slice(prefix.length, -suffix.length).split("_");
  return columns.every((column) => column !== "") ? columns : [];
};

/**
 * Returns the column names involved in a P2002 unique-constraint violation.
 *
 * Prisma's `error.meta` shape is explicitly NOT public API (prisma#28953) and differs by engine and
 * version:
 *  - library / legacy query engine: `meta.target` is a `string[]`
 *  - `@prisma/adapter-pg` before 7.10: `meta.driverAdapterError.cause.constraint.fields`, scraped
 *    from the Postgres DETAIL and possibly quoted
 *  - `@prisma/adapter-pg` 7.10+ (prisma#29587): `cause.constraint.index` holds the constraint name
 *    whenever Postgres reports one — which it always does — and `cause.table` the table; the
 *    column list is no longer passed through
 *
 * We read all three, in that order. This module owns the unstable metadata shape.
 * Returns `[]` when none resolves (callers must still map P2002 to a
 * conflict/domain error, never a 500).
 *
 * Security: only the structured column names are returned. Never surface the constraint name or any
 * other raw `driverAdapterError.cause` field to a response or log — the Postgres DETAIL behind a
 * violation carries the offending values (PII), and unmapped errors pass it through as
 * `cause.detail`.
 */
export const getUniqueConstraintFields = (error: PrismaClientKnownRequestError): string[] => {
  const meta = error.meta as
    | {
        target?: unknown;
        driverAdapterError?: {
          cause?: { constraint?: { fields?: unknown; index?: unknown }; table?: unknown };
        };
      }
    | undefined;

  // Legacy / library-engine shape.
  const legacyTarget = meta?.target;
  if (Array.isArray(legacyTarget)) {
    return toColumnNames(legacyTarget);
  }

  const cause = meta?.driverAdapterError?.cause;

  // Driver-adapter shape before 7.10.
  const adapterFields = cause?.constraint?.fields;
  if (Array.isArray(adapterFields)) {
    return toColumnNames(adapterFields);
  }

  // Driver-adapter shape from 7.10.
  const index = cause?.constraint?.index;
  if (typeof index === "string") {
    return columnsFromIndexName(index, cause?.table);
  }

  return [];
};
