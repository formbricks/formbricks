import { isDebugEnabled } from "@/bridge/host";
import { startRepeatingTimer } from "@/bridge/timers";
import { ApiClient, targetingListPath } from "@/lib/common/api";
import { Config } from "@/lib/common/config";
import { emitWorkspaceRefreshed } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { filterSurveys } from "@/lib/common/utils";
import {
  type TFetchedState,
  getActiveState,
  placeFetchedState,
  setActiveState,
} from "@/lib/workspace/active-state";
import type { TWorkspaceState } from "@/types/config";
import { type ApiErrorResponse, type Result, err, ok } from "@/types/error";

let stopWorkspaceExpiryCheck: (() => void) | null = null;

/**
 * Set once `/targeting` answered 404 and `/environment` then worked (a server older than 6.3, or after a
 * downgrade): from then on this run reads `/environment`, until the next start (ADR 0096). A 404 from
 * both is an unknown workspace, which says nothing about the server.
 */
let isTargetingUnavailable = false;

/** The Targeting list, or the environment state when the server has no Targeting list. */
const requestList = async (
  api: ApiClient,
  { appUrl, workspaceId }: { appUrl: string; workspaceId: string }
): Promise<{
  response: Result<TWorkspaceState, ApiErrorResponse>;
  isTargetingList: boolean;
  url: string;
}> => {
  if (!isTargetingUnavailable) {
    const response = await api.getTargetingList();
    if (response.ok || response.error.status !== 404) {
      return { response, isTargetingList: true, url: `${appUrl}${targetingListPath(workspaceId)}` };
    }
  }
  const response = await api.getWorkspaceState();
  if (response.ok && !isTargetingUnavailable) {
    isTargetingUnavailable = true;
    Logger.getInstance().debug(
      "The server has no Targeting list: using the environment state until the next start."
    );
  }
  return { response, isTargetingList: false, url: `${appUrl}/api/v1/client/${workspaceId}/environment` };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The top-level fields SDK Core reads: the expiry, the surveys, the action classes and the settings. */
export const isWorkspaceStateShape = (value: unknown): boolean => {
  if (!isObject(value) || typeof value.expiresAt !== "string" || !isObject(value.data)) return false;
  const { surveys, actionClasses, settings, workspace } = value.data;
  return (
    Array.isArray(surveys) && Array.isArray(actionClasses) && (isObject(settings) || isObject(workspace))
  );
};

const fetchAndPrepareWorkspaceState = async ({
  appUrl,
  workspaceId,
}: {
  appUrl: string;
  workspaceId: string;
}): Promise<Result<TFetchedState, ApiErrorResponse>> => {
  let url = `${appUrl}${targetingListPath(workspaceId)}`;
  const api = new ApiClient({ appUrl, workspaceId, isDebug: isDebugEnabled() });

  try {
    const list = await requestList(api, { appUrl, workspaceId });
    const { response, isTargetingList } = list;
    url = list.url;

    if (!response.ok) {
      return err({
        code: response.error.code,
        status: response.error.status,
        message: "Error syncing with backend",
        url,
        responseMessage: response.error.message,
      });
    }

    // ENG-7620 #7: a response missing its top-level fields counts as a failed fetch.
    if (!isWorkspaceStateShape(response.data)) {
      return err({
        code: "network_error",
        status: 500,
        message: "Error syncing with backend",
        url,
        responseMessage: "The server sent a broken workspace state",
      });
    }

    // The server responds with `data.workspace` but SDK internals use `data.settings`
    // to avoid `workspace.workspace` nesting. Map the field name here. Until that has
    // happened, `settings` may genuinely be absent, so view the payload through a type
    // that says so.
    const rawData = response.data;
    const legacyData = rawData.data as {
      settings?: TWorkspaceState["data"]["settings"];
      workspace?: TWorkspaceState["data"]["settings"];
    };

    if (legacyData.workspace && !legacyData.settings) {
      legacyData.settings = legacyData.workspace;
      delete legacyData.workspace;
    }

    // The web build works out the clock offset creatives need here; the mobile build keeps the state as is.
    const onWorkspaceFetched = getExtensions().onWorkspaceFetched;
    return ok({ state: onWorkspaceFetched ? onWorkspaceFetched(rawData) : rawData, isTargetingList });
  } catch (e: unknown) {
    const errorTyped = e as ApiErrorResponse;
    return err({
      code: "network_error",
      message: errorTyped.message,
      status: 500,
      url,
      responseMessage: errorTyped.responseMessage ?? "Network error",
    });
  }
};

/**
 * Fetch the Targeting list, or the workspace state on the fallback, from the backend; save it with
 * `placeFetchedState`. Every fetch is followed by the internal `workspace_refreshed` event, ok or not
 * (ENG-7623 #12).
 */
export const fetchWorkspaceState = async (params: {
  appUrl: string;
  workspaceId: string;
}): Promise<Result<TFetchedState, ApiErrorResponse>> => {
  const result = await fetchAndPrepareWorkspaceState(params);
  emitWorkspaceRefreshed(result.ok);
  return result;
};

/**
 * Checks every minute whether the workspace state has expired, and refreshes it when it has. Chained
 * timeouts, not `setInterval` (not in the runtime baseline); the old JS Core also skipped the check
 * outside a browser, so a mobile build never refreshed.
 */
export const addWorkspaceStateExpiryCheckListener = (): void => {
  const appConfig = Config.getInstance();
  const logger = Logger.getInstance();

  const updateInterval = 1000 * 60; // every minute

  if (stopWorkspaceExpiryCheck !== null) return;

  const intervalHandler = async (): Promise<void> => {
    const { expiresAt } = getActiveState(appConfig.get());

    try {
      // check if the workspace state has not expired yet

      if (new Date(expiresAt) >= new Date()) {
        return;
      }

      logger.debug("Workspace state has expired. Starting sync.");

      const { appUrl, workspaceId } = appConfig.get();
      const workspace = await fetchWorkspaceState({ appUrl, workspaceId });

      // A forced setup can move to another workspace while the request is out: this answer is not its.
      const current = appConfig.peek();
      if (current?.workspaceId !== workspaceId || current.appUrl !== appUrl) return;

      if (workspace.ok) {
        // The user as it is now: a `logout` or user switch may have come while the request was out.
        const filteredSurveys = filterSurveys(workspace.data.state, appConfig.get().user);

        appConfig.update({
          ...appConfig.get(),
          ...placeFetchedState(appConfig.get(), workspace.data),
          filteredSurveys,
        });

        getExtensions().onWorkspaceRefreshed?.();
      } else {
        throw new Error(
          `Error fetching workspace state: ${workspace.error.code} (status ${workspace.error.status.toString()})`
        );
      }
    } catch (e) {
      logger.error(`Error during expiry check: ${e instanceof Error ? e.message : String(e)}`);
      logger.debug("Extending config and try again later.");
      const existingConfig = appConfig.get();
      const extended = {
        ...getActiveState(existingConfig),
        expiresAt: new Date(Date.now() + 1000 * 60 * 30), // 30 minutes
      };
      appConfig.update({
        ...existingConfig,
        ...setActiveState(existingConfig, extended),
      });
    }
  };

  stopWorkspaceExpiryCheck = startRepeatingTimer(intervalHandler, updateInterval);
};

export const clearWorkspaceStateExpiryCheckListener = (): void => {
  if (stopWorkspaceExpiryCheck) {
    stopWorkspaceExpiryCheck();
    stopWorkspaceExpiryCheck = null;
  }
};
