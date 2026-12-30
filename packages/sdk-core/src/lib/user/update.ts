import { errorName } from "@formbricks/types/error-handlers";
import { isDebugEnabled } from "@/bridge/host";
import { ApiClient } from "@/lib/common/api";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { filterSurveys } from "@/lib/common/utils";
import { getActiveState } from "@/lib/workspace/active-state";
import { type TUpdates, type TUserState } from "@/types/config";
import { type ApiErrorResponse, type Result, type ResultError, err, ok } from "@/types/error";

type TDisplay = TUserState["data"]["displays"][number];

const isUserState = (value: unknown): value is TUserState => {
  if (typeof value !== "object" || value === null) return false;
  const { data } = value as { data?: unknown };
  if (typeof data !== "object" || data === null) return false;
  const { segments, displays, responses } = data as Record<string, unknown>;
  return Array.isArray(segments) && Array.isArray(displays) && Array.isArray(responses);
};

/** 0 for a date that can't be read or is later than `latest`, so any usable date beats it. */
const timeOf = ({ createdAt }: TDisplay, latest = Infinity): number => {
  const time = new Date(createdAt).getTime();
  return time <= latest ? time : 0;
};

/**
 * The server's displays plus the local ones it doesn't know yet, oldest first. Display times differ
 * between the two (the server stamps its own), so a display is matched by survey, not by time: each server
 * display covers the survey's oldest local one, and only the newer local ones are added. That keeps a
 * display both sides know from counting twice toward a display limit.
 *
 * A covered local display can still be one the server never heard of: seen here before logging in, while
 * the server knows an older one from another device. So the later of the two is kept, because
 * `displayIntervalDays` counts from the newest display (ADR 0128). A local date more than a day ahead
 * comes from a wrong device clock and gives way to the server's: it could hide the survey for long.
 */
const mergeDisplays = (local: readonly TDisplay[], server: readonly TDisplay[]): TDisplay[] => {
  const latest = Date.now() + 24 * 60 * 60 * 1000;
  // Local displays are appended as they happen, so each survey's list ends with its oldest, for `pop`.
  const bySurvey = new Map<string, TDisplay[]>();
  for (const display of [...local].reverse()) {
    if (!bySurvey.get(display.surveyId)?.push(display)) bySurvey.set(display.surveyId, [display]);
  }
  const localOnly = new Set(local);
  // The server lists its newest first.
  const known = [...server].reverse().map((display) => {
    const seenHere = bySurvey.get(display.surveyId)?.pop();
    if (!seenHere) return display;
    localOnly.delete(seenHere);
    return timeOf(seenHere, latest) > timeOf(display) ? seenHere : display;
  });
  return [...known, ...localOnly];
};

const laterOf = (a: Date | string | null, b: Date | string | null): Date | null => {
  if (a === null || b === null) {
    const only = a ?? b;
    return only === null ? null : new Date(only);
  }
  return new Date(Math.max(new Date(a).getTime(), new Date(b).getTime()));
};

/**
 * ENG-7620 #11: a `/user` answer is merged with the local history, not put in its place. Displays and
 * responses are combined without duplicates, `lastDisplayAt` is the later of the two, and segments,
 * `contactId` and every other field come from the server. The old JS Core replaced the local state, so a
 * display the server hadn't stored yet was forgotten.
 */
export const mergeUserState = (local: TUserState, server: TUserState): TUserState => ({
  ...server,
  // The server never has them.
  continueKeys: local.continueKeys,
  data: {
    ...server.data,
    displays: mergeDisplays(local.data.displays, server.data.displays),
    responses: [...new Set([...server.data.responses, ...local.data.responses])],
    lastDisplayAt: laterOf(local.data.lastDisplayAt, server.data.lastDisplayAt),
  },
});

export const sendUpdatesToBackend = async ({
  appUrl,
  workspaceId,
  updates,
}: {
  appUrl: string;
  workspaceId: string;
  updates: TUpdates;
}): Promise<
  Result<
    {
      state: TUserState;
      messages?: string[];
      errors?: string[];
    },
    ApiErrorResponse
  >
> => {
  const url = `${appUrl}/api/v1/client/${workspaceId}/user`;

  try {
    const api = new ApiClient({
      appUrl,
      workspaceId,
      isDebug: isDebugEnabled(),
    });

    const response = await api.createOrUpdateUser({
      userId: updates.userId,
      attributes: updates.attributes,
    });

    if (!response.ok) {
      return err({
        code: response.error.code,
        status: response.error.status,
        message: `Error updating user with userId ${updates.userId}`,
        url,
        responseMessage: response.error.message,
      });
    }

    // A broken answer counts as a failed call (ENG-7620 #7).
    if (!isUserState((response.data as { state?: unknown }).state)) {
      return err({
        code: "network_error",
        status: 500,
        message: `Error updating user with userId ${updates.userId}`,
        url,
        responseMessage: "The server sent a broken user state",
      });
    }

    return ok(response.data);
  } catch (e) {
    const errorTyped = e as { message?: string };

    const error = err({
      code: "network_error",
      message: errorTyped.message ?? "Error fetching the person state",
      status: 500,
      url,
      responseMessage: errorTyped.message ?? "Unknown error",
    });

    return error as ResultError<ApiErrorResponse>;
  }
};

export const sendUpdates = async ({
  updates,
  isCurrent = () => true,
}: {
  updates: TUpdates;
  /** `false` once a user switch, `logout` or a clean start came after the call went out. */
  isCurrent?: () => boolean;
}): Promise<Result<{ hasWarnings: boolean }, ApiErrorResponse>> => {
  const config = Config.getInstance();
  const logger = Logger.getInstance();

  const { appUrl, workspaceId } = config.get();
  // update endpoint call
  const url = `${appUrl}/api/v1/client/${workspaceId}/user`;

  try {
    const updatesResponse = await sendUpdatesToBackend({ appUrl, workspaceId, updates });

    if (!updatesResponse.ok) {
      return err(updatesResponse.error);
    }
    // The answer is about a user this config no longer holds: writing it would bring that user back.
    if (!isCurrent()) return ok({ hasWarnings: false });

    const userState = mergeUserState(config.get().user, updatesResponse.data.state);
    const filteredSurveys = filterSurveys(getActiveState(config.get()), userState);

    // Both are notes the server writes for the app's developer, as the old JS Core logged them:
    // `errors` (e.g. invalid attribute keys) always show, `messages` (e.g. "Created new attribute
    // 'age'") only in debug. They name keys and types, and at most echo a value this app just sent.
    const { messages, errors } = updatesResponse.data;
    errors?.forEach((error) => {
      logger.error(`User update error: ${error}`);
    });
    messages?.forEach((message) => {
      logger.debug(`User update message: ${message}`);
    });

    config.update({
      ...config.get(),
      user: userState,
      filteredSurveys,
    });

    return ok({ hasWarnings: Boolean(errors?.length) });
  } catch (e) {
    logger.error(`error in sending updates: ${errorName(e)}`);

    if ("code" in (e as ApiErrorResponse)) {
      const errorTyped = e as ApiErrorResponse;
      return err({
        code: errorTyped.code,
        message: errorTyped.message,
        status: errorTyped.status,
        url,
        responseMessage: errorTyped.responseMessage,
      });
    }

    return err({
      code: "network_error",
      message: "Error sending updates",
      status: 500,
      url,
      responseMessage: "Unknown error",
    });
  }
};
