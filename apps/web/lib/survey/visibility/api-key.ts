import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { type TAuthorizationAction, type TAuthorizationResourceForAction, can } from "@/lib/authorization";
import type { TSurveyActorContext } from "./actor-context";
import { buildVisibleSurveyWhere } from "./predicate";

/**
 * The visibility rules for the API-key-only management APIs (v1, v2), ENG-3282. An API key never sees
 * a restricted survey or one with a change pending (K-1), so its predicate needs no per-caller check.
 */

/** Who an API key is, for the visibility predicate in either form (Prisma `where` or raw SQL). */
export const API_KEY_SURVEY_ACTOR: TSurveyActorContext = { enforced: true, kind: "apiKey" };

/** The `Survey` clause every list an API key reads must carry. `{}` while the marker is off. */
export const getApiKeyVisibleSurveyWhere = async (): Promise<Prisma.SurveyWhereInput> =>
  buildVisibleSurveyWhere(API_KEY_SURVEY_ACTOR);

/**
 * For a route that already passed its workspace check: whether the key may act on this survey or
 * response too. Always `true` while the marker is off, so those routes make exactly the checks they
 * made before ENG-3282.
 */
export const canApiKeyReachSurveyResource = async <TAction extends TAuthorizationAction>(
  apiKeyId: string,
  action: TAction,
  resource: TAuthorizationResourceForAction<NoInfer<TAction>>
): Promise<boolean> => {
  return can({ type: "apiKey", id: apiKeyId }, action, resource);
};

/** The survey and response permission each management HTTP method needs, matching its workspace ladder. */
export const SURVEY_ACTION_FOR_METHOD = {
  DELETE: "survey.manage",
  GET: "survey.read",
  POST: "survey.write",
  PUT: "survey.write",
} as const;

export const RESPONSE_ACTION_FOR_METHOD = {
  DELETE: "response.manage",
  GET: "response.read",
  POST: "response.write",
  PUT: "response.write",
} as const;
