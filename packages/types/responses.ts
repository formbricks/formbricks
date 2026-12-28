import { z } from "zod";
import type { TWithCalBookings } from "./cal-booking";
import { ZId } from "./common";
import { ZSurveyQuota } from "./quota";
import {
  ZResponseContact,
  ZResponseContactAttributes,
  ZResponseData,
  ZResponseDataInput,
  ZResponseTtc,
  ZResponseTtcInput,
  ZResponseVariables,
  ZResponseVariablesInput,
} from "./response-fields";
import { ZResponseOutcome } from "./response-filter-conditions";
import { ZAutoCapturedResponseMeta, ZResponseMeta, ZResponseMetaInput } from "./response-meta";
import { ZResponseChoiceIdsInput } from "./response-provenance";
import { ZSurveyInviteToken } from "./survey-invite";
import { ZResponseNotShown, ZResponseNotShownInput } from "./surveys/not-shown";
import { ZSurvey } from "./surveys/types";
import { ZTag } from "./tags";

export const ZResponse = z.object({
  id: z.cuid2(),
  createdAt: z.date(),
  updatedAt: z.date(),
  surveyId: z.cuid2(),
  displayId: z.string().nullish(),
  contact: ZResponseContact.nullable(),
  contactAttributes: ZResponseContactAttributes,
  finished: z.boolean(),
  endingId: z.string().nullish(),
  data: ZResponseData,
  variables: ZResponseVariables,
  ttc: ZResponseTtc.optional(),
  tags: z.array(ZTag),
  meta: ZResponseMeta,
  singleUseId: z.string().nullable(),
  language: z.string().nullable(),
  // `nullish` so a snapshot built before the column existed (a queued job, a fixture) still parses;
  // every select reads the column, so a live response always carries it, `null` when unset.
  outcome: ZResponseOutcome.nullish(),
});

export type TResponse = z.infer<typeof ZResponse>;

export const ZResponseInput = z.object({
  createdAt: z.coerce.date().optional(),
  updatedAt: z.coerce.date().optional(),
  workspaceId: z.cuid2(),
  surveyId: z.cuid2(),
  userId: z.string().nullish(),
  displayId: z.string().nullish(),
  singleUseId: z.string().nullable().optional(),
  pinAuthToken: z.string().nullish(),
  // The survey client already sends this on every create (see `response-queue.ts`), but it used to be
  // absent from this schema, so Zod stripped it before the v1 handler could enforce the reCAPTCHA gate.
  recaptchaToken: z.string().nullish(),
  finished: z.boolean(),
  endingId: z.string().nullish(),
  language: z.string().optional(),
  data: ZResponseDataInput,
  variables: ZResponseVariablesInput.optional(),
  ttc: ZResponseTtcInput.optional(),
  // Collected choice identity is excluded here: only the client's bounded top-level `choiceIds`
  // contract may write it. The remaining metadata keeps the existing format; ingest routes still
  // derive server-owned fields such as userAgent and ipAddress themselves.
  meta: ZResponseMetaInput.optional(),
});

// `TWithCalBookings` is not in `ZResponseInput` on purpose: the client routes derive it from the survey
// and the incoming data, so a client-sent value is stripped by the parse and never reaches the column.
export type TResponseInput = z.infer<typeof ZResponseInput> & TWithCalBookings;

/**
 * Mark as low quality from the survey (ENG-6933, ADR 0022/0024): a rule's action asks the server to set the
 * response's outcome to Low quality, with the create or update that follows it. The flag is one way: only
 * `true` is accepted, it never clears an outcome and sets no other value. The server sets the outcome and
 * queues the Hub reconcile, exactly as a reviewer marking the response does.
 *
 * Only the client response routes take it, so it lives on the client inputs below and not on
 * `ZResponseInput` / `ZResponseUpdateInput`, which the management APIs share and document.
 */
export const ZResponseMarkLowQuality = z.literal(true);

/**
 * The page can keep a continue key (Finish later, ADR 0124), so the create should give one when it leaves the
 * response unfinished. Only the client create routes take it. A page that doesn't ask gets none, so a link with
 * offline support and older bundles work as before.
 */
export const ZResponseRequestContinueKey = z.literal(true).optional();

/**
 * The secret half of a key (Finish later, ADR 0124): 32 random bytes in base64url. In a mobile app SDK Core gets
 * one before the survey opens and the create sends it, since the released SDKs can't pass a key back. Never log it.
 */
export const CONTINUE_SECRET_LENGTH = 43;
export const ZResponseContinueSecret = z
  .string()
  .length(CONTINUE_SECRET_LENGTH)
  .regex(/^[\w-]+$/)
  .optional();

/**
 * The answers an email embed's link brought, as the link spells them (ADR 0124), on the save that stores one of
 * them. The server keeps only a fingerprint, in the browser's cookie, and never stores or logs them.
 */
export const RESPONSE_LINK_ANSWERS_MAX_LENGTH = 4096;
export const ZResponseLinkAnswers = z.string().max(RESPONSE_LINK_ANSWERS_MAX_LENGTH).optional();

/**
 * The distribution whose link the survey runs on (ADR 0113), sent by the survey with every create and
 * update. The server only takes it after checking it is an Active distribution of the survey, and refuses
 * the write otherwise; an invite's response takes the invite's instead. Client routes only, like the flag
 * above.
 */
export const ZResponseDistributionId = ZId.nullish();

/**
 * The survey's create input on the public client routes (`POST /api/v1|v2/client/{workspaceId}/responses`):
 * `ZResponseInput` plus the Mark as low quality flag (ENG-6933) and the not-shown record (ENG-6936). Kept off
 * `ZResponseInput` itself, which the v1 and v2 management APIs also parse, so their contracts stay as they are.
 */
export const ZClientResponseInput = ZResponseInput.extend({
  choiceIds: ZResponseChoiceIdsInput.optional(),
  markLowQuality: ZResponseMarkLowQuality.optional(),
  notShown: ZResponseNotShownInput.optional(),
  inviteToken: ZSurveyInviteToken.nullish(),
  distributionId: ZResponseDistributionId,
  requestContinueKey: ZResponseRequestContinueKey,
  continueSecret: ZResponseContinueSecret,
  linkAnswers: ZResponseLinkAnswers,
});

export type TClientResponseInput = z.infer<typeof ZClientResponseInput> & TWithCalBookings;

export const ZResponseUpdateInput = z.object({
  finished: z.boolean().optional(),
  endingId: z.string().nullish(),
  data: ZResponseDataInput.optional(),
  variables: ZResponseVariablesInput.optional(),
  ttc: ZResponseTtcInput.optional(),
  language: z.string().optional(),
  pinAuthToken: z.string().nullish(),
});

// Same as `TResponseInput`: bookings ride beside the parsed input, never inside the schema.
export type TResponseUpdateInput = z.infer<typeof ZResponseUpdateInput> & TWithCalBookings;

/**
 * The survey's update input on the public client route
 * (`PUT /api/v1|v2/client/{workspaceId}/responses/{responseId}`): `ZResponseUpdateInput` plus the Mark as
 * low quality flag (ENG-6933) and the not-shown record (ENG-6936). The survey sends the whole current
 * not-shown record with every update; the server replaces the stored one with it and removes the answers
 * it lists. Kept off `ZResponseUpdateInput`, which the management APIs also parse.
 */
export const ZClientResponseUpdateInput = ZResponseUpdateInput.extend({
  choiceIds: ZResponseChoiceIdsInput.optional(),
  markLowQuality: ZResponseMarkLowQuality.optional(),
  notShown: ZResponseNotShownInput.optional(),
  inviteToken: ZSurveyInviteToken.nullish(),
  distributionId: ZResponseDistributionId,
  linkAnswers: ZResponseLinkAnswers,
});

export type TClientResponseUpdateInput = z.infer<typeof ZClientResponseUpdateInput> & TWithCalBookings;

export const ZResponseWithSurvey = ZResponse.extend({
  survey: ZSurvey,
});

export type TResponseWithSurvey = z.infer<typeof ZResponseWithSurvey>;

export const ZResponseUpdate = z.object({
  finished: z.boolean(),
  data: ZResponseData,
  choiceIds: ZResponseChoiceIdsInput.optional(),
  language: z.string().optional(),
  variables: ZResponseVariables.optional(),
  ttc: ZResponseTtcInput.optional(),
  // Only what a browser can actually observe, plus `country` and the `latitude`/`longitude` pair when
  // the host set them explicitly. The other server-derived keys (`userAgent`, `ipAddress`) stay out
  // on purpose: this is the renderer-to-queue shape, and the renderer has no business claiming a
  // value the ingest route derives from the request itself.
  meta: ZAutoCapturedResponseMeta.extend({
    url: z.string().optional(),
    source: z.string().optional(),
    country: z.string().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
    action: z.string().optional(),
    // The id only: the ingest routes check it and stamp the name (ENG-4001).
    openedByCreativeId: z.string().optional(),
  }).optional(),
  // `ZResponseData`, not the narrower `ZResponseHiddenFieldValue`: `ResponseQueue` merges this map
  // over `data` on every submit, so `data`'s value shape is literally its type. The renderer now
  // sends the record the ingest contract produced (ENG-1845), which — like `data` — can carry a
  // question answer's shape for a key that collided with an element id.
  hiddenFields: ZResponseData.optional(),
  displayId: z.string().nullish(),
  endingId: z.string().nullish(),
  // A rule marked the response Low quality on this submit (ENG-6933). Sent with this write and kept by
  // the accumulated response, so a create built from it carries the flag too.
  markLowQuality: ZResponseMarkLowQuality.optional(),
  /** The whole current not-shown record (ENG-6936), sent with every create and update. */
  notShown: ZResponseNotShownInput.optional(),
  linkAnswers: ZResponseLinkAnswers,
});

export type TResponseUpdate = z.infer<typeof ZResponseUpdate>;

export const ZResponseTableData = z.object({
  responseId: z.string(),
  singleUseId: z.string().nullable(),
  createdAt: z.date(),
  status: z.string(),
  verifiedEmail: z.string(),
  tags: z.array(ZTag),
  language: z.string().nullable(),
  responseData: ZResponseData,
  /** Form fields answers by element id: `responseData` also holds matrix answers under their row labels. */
  formAnswers: ZResponseData,
  variables: ZResponseVariables,
  person: ZResponseContact.nullable(),
  contactAttributes: ZResponseContactAttributes,
  meta: ZResponseMeta,
  /**
   * Reserved-field values already resolved and rendered, keyed by column id (ENG-2540). Precomputed
   * on the row like `variables` and `responseData`, rather than read out of `meta` by a per-column
   * switch: resolution belongs to the catalog's own accessors, which apply the `redactQuery` policy
   * and the dataType coercion, and `meta` alone cannot express a field that is not stored under its
   * own name (`deviceType` lives at `meta.userAgent.device`).
   */
  reservedValues: z.record(z.string(), z.string()),
  quotas: z.array(z.string()).optional(),
  outcome: ZResponseOutcome.nullish(),
  /** The name of the distribution the response came through (ENG-8347); `null` for an app survey. */
  distribution: z.string().nullish(),
});

export type TResponseTableData = z.infer<typeof ZResponseTableData>;

export const ZResponseWithQuotas = ZResponse.extend({
  quotas: z.array(ZSurveyQuota.pick({ id: true, name: true })).optional(),
  /**
   * What the respondent was not shown (ENG-6936, ADR 0029); `null` means unknown. Read only for the
   * app's own results (the responses page and the response card): it is not on `ZResponse`, and the
   * shared response selection leaves it out, so webhooks, integrations and the v1/v2 payloads stay
   * exactly as before.
   */
  notShown: ZResponseNotShown.nullish(),
  /**
   * The survey invite the response came from (ADR 0079); `null` without one. Read for the app's own
   * results, the export and Workflows, and served by the webhook body and API v3 through their own
   * reads. Not on `ZResponse` for the reason `notShown` isn't: the v1 and v2 payloads stay as they were.
   */
  inviteId: z.string().nullish(),
  /**
   * The distribution the response came through (ENG-8347), by its current name; `null` for an app survey.
   * A link survey's response with no distribution shows its Survey link (ADR 0113). Read for the app's own
   * results only, like `notShown`.
   */
  distribution: z.object({ id: z.string(), name: z.string() }).nullish(),
});

export type TResponseWithQuotas = z.infer<typeof ZResponseWithQuotas>;

export {
  MAX_RESPONSE_DATA_KEYS,
  MAX_RESPONSE_DATA_VALUES,
  MAX_RESPONSE_DATA_ENTRIES,
  MAX_RESPONSE_VARIABLE_KEYS,
} from "./response-limits";

export { ZResponseChoiceIds, ZResponseChoiceIdsInput, type TResponseChoiceIds } from "./response-provenance";

export {
  ZResponseDataValue,
  type TResponseDataValue,
  ZResponseData,
  type TResponseData,
  ZResponseVariables,
  type TResponseVariables,
  isPlainRecord,
  RESPONSE_DATA_LIMIT_MESSAGES,
  type TSizeCheckFailure,
  withSizeCheck,
  checkFlatMap,
  checkResponseDataSize,
  ZResponseDataInput,
  ZResponseVariablesInput,
  ZResponseTtc,
  type TResponseTtc,
  MAX_RESPONSE_TTC,
  ZResponseTtcInput,
  type TResponseTtcInput,
  ZResponseContactAttributes,
  type TResponseContactAttributes,
  ZSurveyContactAttributes,
  type TSurveyContactAttributes,
  ZSurveyMetaFieldFilter,
  type TSurveyMetaFieldFilter,
  ZResponseHiddenFieldsFilter,
  type TResponseHiddenFieldsFilter,
  ZResponseContact,
  type TResponseContact,
  ZResponseHiddenFieldValue,
  type TResponseHiddenFieldValue,
} from "./response-fields";

export {
  ZResponseFilterCondition,
  ZResponseOutcome,
  type TResponseOutcome,
  ZResponseStatusFilter,
  type TResponseStatusFilter,
  ZResponseFilterCriteriaShown,
  type TResponseFilterCriteriaShown,
} from "./response-filter-conditions";

export {
  ZResponseFilterCriteria,
  type TResponseFilterCriteria,
  ZResponseFilterCriteriaFromJson,
} from "./response-filters";

export {
  ZAutoCapturedResponseMeta,
  type TAutoCapturedResponseMeta,
  ZResponseMeta,
  type TResponseMeta,
  pickAutoCapturedResponseMeta,
  normalizeCountryCode,
  type TResponseCoordinates,
  normalizeCoordinates,
} from "./response-meta";
