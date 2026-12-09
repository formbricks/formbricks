import "server-only";
import { type TWorkflowRunContext, WORKFLOW_SECRET_MASK } from "@formbricks/workflows";
import { isSurveyInviteTokenShape } from "@/modules/survey-invites/lib/token";

/**
 * A run never stores an invite link (ADR 0081). A Create invite step's link lives in the run's memory
 * only, as `steps.<id>.surveyInviteLink`; whatever a step records (its output, its error, a request it saves for a
 * "Don't wait" job) has every invite token of the run replaced by `••••••`, the mask secret header values
 * use. A record that a job sends later keeps, in order, the invites whose tokens it masked, so the job can
 * put each link back from its invite.
 */

/** An invite whose link the run holds in memory. */
export interface TRunInviteToken {
  stepId: string;
  inviteId: string;
  token: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const LINK_TOKEN = /\/i\/([^/?#]+)/;

/** The token of an invite link, or null for anything else (a Test run's placeholder link included). */
export const getInviteLinkToken = (link: string): string | null => {
  const token = LINK_TOKEN.exec(link)?.[1];
  return token && isSurveyInviteTokenShape(token) ? token : null;
};

/** The invite links the run holds so far: the outputs of its Create invite steps (`surveyInviteLink` and `surveyInviteId`). */
export const collectRunInviteTokens = (context: TWorkflowRunContext): TRunInviteToken[] =>
  Object.entries(context.steps).flatMap(([stepId, variables]) => {
    if (
      !isRecord(variables) ||
      typeof variables.surveyInviteLink !== "string" ||
      typeof variables.surveyInviteId !== "string"
    ) {
      return [];
    }
    const token = getInviteLinkToken(variables.surveyInviteLink);
    return token ? [{ stepId, inviteId: variables.surveyInviteId, token }] : [];
  });

/** Every string in `value` mapped through `map`, object keys included, in document order. */
const mapStrings = (value: unknown, map: (text: string) => string): unknown => {
  if (typeof value === "string") return map(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, map));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [map(key), mapStrings(item, map)]));
  }
  return value;
};

/**
 * `value` with each of the invites' tokens masked, and the invite of each masked token in the order they
 * were found. Tokens are 22 letters and digits, so URL-encoding and JSON escaping leave them as they are:
 * a link in a URL, a header, a JSON body or an echoed response is caught wherever it sits.
 */
export const maskInviteTokens = <T>(
  value: T,
  invites: readonly TRunInviteToken[]
): { value: T; maskedInviteIds: string[] } => {
  const maskedInviteIds: string[] = [];
  if (invites.length === 0) return { value, maskedInviteIds };
  const byToken = new Map(invites.map((invite) => [invite.token, invite.inviteId]));
  const pattern = new RegExp(invites.map((invite) => invite.token).join("|"), "g");
  const masked = mapStrings(value, (text) =>
    text.replaceAll(pattern, (token) => {
      maskedInviteIds.push(byToken.get(token) as string);
      return WORKFLOW_SECRET_MASK;
    })
  ) as T;
  return { value: masked, maskedInviteIds };
};

/**
 * `value` with the masked tokens put back, in the order `maskInviteTokens` found them. A string that is
 * the mask and nothing else is a secret header's value, which is put back by its header, never here.
 * Null when the masks found don't match the tokens given, so nothing is sent with a link half restored.
 */
export const putBackInviteTokens = <T>(value: T, tokensInOrder: readonly string[]): T | null => {
  let next = 0;
  let mismatch = false;
  const restored = mapStrings(value, (text) => {
    if (text === WORKFLOW_SECRET_MASK) return text;
    return text.replaceAll(WORKFLOW_SECRET_MASK, () => {
      const token = tokensInOrder.at(next);
      next += 1;
      if (token === undefined) {
        mismatch = true;
        return WORKFLOW_SECRET_MASK;
      }
      return token;
    });
  }) as T;
  return mismatch || next !== tokensInOrder.length ? null : restored;
};

const STEP_LINK_REFERENCE = /steps\.([A-Za-z0-9_-]+)\.surveyInviteLink(?![A-Za-z0-9_-])/g;

/**
 * The Create invite steps whose link these settings insert but the run doesn't hold: steps taken from
 * their stored result by a retried job, which kept only the masked link (`maskedLink`).
 */
const findLinksToRestore = (config: unknown, context: TWorkflowRunContext): string[] => {
  const referenced = new Set(
    [...JSON.stringify(config).matchAll(STEP_LINK_REFERENCE)].map((match) => match[1])
  );
  return [...referenced].filter((stepId) => {
    const variables = context.steps[stepId];
    return (
      isRecord(variables) &&
      typeof variables.surveyInviteId === "string" &&
      typeof variables.surveyInviteLink !== "string"
    );
  });
};

/**
 * Before a step runs: rebuilds each Create invite link its settings insert that the run doesn't hold,
 * from the invite's stored token and the masked link the step kept (its link parameters), into the run's
 * memory. Returns the steps whose invite no longer exists, so their link can't be rebuilt: the step that
 * uses one fails for good (spec 5.3).
 */
export const restoreInviteLinks = async (
  config: unknown,
  context: TWorkflowRunContext,
  readTokens: (inviteIds: string[]) => Promise<Map<string, string>>
): Promise<string[]> => {
  const stepIds = findLinksToRestore(config, context);
  if (stepIds.length === 0) return [];
  const steps = stepIds.map((stepId) => ({ stepId, variables: context.steps[stepId] }));
  const tokens = await readTokens(steps.map(({ variables }) => variables.surveyInviteId as string));
  const missing: string[] = [];
  for (const { stepId, variables } of steps) {
    const token = tokens.get(variables.surveyInviteId as string);
    if (token === undefined || typeof variables.maskedLink !== "string") {
      missing.push(stepId);
      continue;
    }
    variables.surveyInviteLink = variables.maskedLink.replace(WORKFLOW_SECRET_MASK, token);
  }
  return missing;
};
