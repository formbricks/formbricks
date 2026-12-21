import type { TArrayBudget } from "@/app/api/v3/lib/array-budget";

/**
 * Every limit of survey invites, in one place (spec 5.2, "Limits"). Each is enforced before any work, has
 * a test at its boundary, and is refused with an error that names it: 413 for the body, 422 otherwise.
 * The create call's rate limits live with the other budgets in `rate-limit-configs.ts`
 * (`v3SurveyInviteCreateCalls`, `v3SurveyInvitesCreated`).
 */

/** Rows one create call takes (ADR 0075). */
export const SURVEY_INVITES_MAX_ROWS_PER_CREATE = 1000;

/**
 * Contacts one "Invite a segment" call makes invites for. It writes them in batches of the create limit
 * and returns every link in one CSV, so a larger segment is refused rather than half made.
 */
export const SURVEY_INVITES_MAX_SEGMENT_CONTACTS = 10_000;

/** Rows one `create_survey_invites` MCP call takes: an agent's batches stay small. */
export const SURVEY_INVITES_MAX_ROWS_PER_MCP_CREATE = 100;

/**
 * The create call's body, raised above the v3 default of 2 MB. It binds before the row limit: 1,000 rows
 * with 16 KB of Embedded Data each are about 16 MB.
 */
export const SURVEY_INVITES_CREATE_BODY_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * The pre-schema array walk for the create body. Its only array is `invites`, and the row limit above is
 * answered with a 422 that names it, so the walk lets ten times that through to the operation instead of
 * cutting it off with its own 400 at 1,000. Anything longer is refused by the walk. Sized from the row
 * limit, like the contacts import's budget.
 */
export const SURVEY_INVITES_CREATE_ARRAY_BUDGET: TArrayBudget = {
  maxItems: SURVEY_INVITES_MAX_ROWS_PER_CREATE * 10,
  maxTotalElements: SURVEY_INVITES_MAX_ROWS_PER_CREATE * 10,
};

/** One invite's Embedded Data as JSON, after an update is merged. */
export const SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES = 16 * 1024;

/** An external reference, in characters (code points). */
export const SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH = 255;

/** Values in `filter[externalReference][in]`. */
export const SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX = 100;

/** The list's page size over REST. */
export const SURVEY_INVITES_LIST_DEFAULT_LIMIT = 50;
export const SURVEY_INVITES_LIST_MAX_LIMIT = 250;

/** The list's page size over MCP: small pages, as the handbook asks. */
export const SURVEY_INVITES_MCP_LIST_DEFAULT_LIMIT = 20;
export const SURVEY_INVITES_MCP_LIST_MAX_LIMIT = 50;
