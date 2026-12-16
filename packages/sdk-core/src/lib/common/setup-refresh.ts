import { startRepeatingTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { getIsSetup } from "@/lib/common/status";
import { filterSurveys, isNowExpired } from "@/lib/common/utils";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { UpdateQueue } from "@/lib/user/update-queue";
import { getActiveState, placeFetchedState } from "@/lib/workspace/active-state";
import { fetchWorkspaceState } from "@/lib/workspace/state";
import type { TConfig } from "@/types/config";
import { type ForbiddenError, type NetworkError, type Result, err, okVoid } from "@/types/error";

// Setup from a kept saved state: its refresh, and the 60 s recovery check when that refresh fails.

/** Where setup takes the SDK: the workspace and app URL the `setup` command names. */
export interface TSetupTarget {
  appUrl: string;
  workspaceId: string;
}

export const environmentUrl = ({ appUrl, workspaceId }: TSetupTarget): string =>
  `${appUrl}/api/v1/client/${workspaceId}/environment`;

const refreshWorkspace = async (
  target: TSetupTarget,
  always: boolean
): Promise<Result<void, NetworkError | ForbiddenError>> => {
  const logger = Logger.getInstance();
  const config = Config.getInstance();
  if (!always && !isNowExpired(new Date(getActiveState(config.get()).expiresAt))) {
    // A fresh Targeting list saved without a `workspace` still gets the one older readers need to keep the user.
    const saved = config.get();
    if (saved.targeting && !(saved as Partial<TConfig>).workspace) {
      config.update({
        ...saved,
        ...placeFetchedState(null, { state: saved.targeting, isTargetingList: true }),
      });
    }
    return okVoid();
  }

  logger.debug(always ? "Refetching workspace state" : "Workspace state expired. Syncing.");
  const workspaceResponse = await fetchWorkspaceState(target);
  if (!workspaceResponse.ok) {
    logger.error(
      `Error fetching workspace state: ${workspaceResponse.error.code} (status ${workspaceResponse.error.status.toString()})`
    );
    // A refusal stays one, as on a first setup; anything else counts as the network.
    return err({
      code: workspaceResponse.error.code === "forbidden" ? "forbidden" : "network_error",
      message: "Error fetching workspace state",
      status: workspaceResponse.error.status,
      url: environmentUrl(target),
      responseMessage: workspaceResponse.error.message,
    });
  }
  // The 60 s recovery check's fetch can come back after a newer setup moved to another workspace.
  const current = config.peek();
  if (current?.workspaceId !== target.workspaceId || current.appUrl !== target.appUrl) {
    return err({
      code: "network_error",
      message: "Error fetching workspace state",
      status: 500,
      url: environmentUrl(target),
      responseMessage: "Setup moved on",
    });
  }
  const { state } = workspaceResponse.data;
  logger.debug(`Fetched ${state.data.surveys.length.toString()} surveys from the backend`);
  config.update({ ...current, ...placeFetchedState(current, workspaceResponse.data) });
  return okVoid();
};

const refreshUser = async (target: TSetupTarget, always: boolean): Promise<Result<void, NetworkError>> => {
  const logger = Logger.getInstance();
  const config = Config.getInstance();
  const { user } = config.get();
  const isExpired = user.expiresAt !== null && isNowExpired(new Date(user.expiresAt));
  if (!always && !isExpired) return okVoid();

  if (!user.data.userId) {
    if (!always) config.update({ ...config.get(), user: DEFAULT_USER_STATE_NO_USER_ID });
    return okVoid();
  }

  logger.debug(always ? "Refetching user state" : "User state expired. Syncing.");
  const updateQueue = UpdateQueue.getInstance();
  updateQueue.updateUserId(user.data.userId);
  if (await updateQueue.processUpdates({ now: true })) return okVoid();

  logger.error("Error updating user state");
  return err({
    code: "network_error",
    message: "Error updating user state",
    status: 500,
    url: `${target.appUrl}/api/v2/client/${target.workspaceId}/user`,
    responseMessage: "Unknown error",
  });
};

/**
 * Refreshes a kept saved state: the workspace and the identified user when they expired, or both when
 * `always` (debug mode, `force`). The user goes through the update queue like every `/user` call
 * (ENG-7620 #13). An anonymous user whose state expired goes back to the default.
 */
const refreshSavedState = async (
  target: TSetupTarget,
  { always }: { always: boolean }
): Promise<Result<void, NetworkError | ForbiddenError>> => {
  const workspace = await refreshWorkspace(target, always);
  if (!workspace.ok) return workspace;
  const user = await refreshUser(target, always);
  if (!user.ok) return user;

  // Filtered again even when nothing expired: the saved list may predate the rules this SDK Core applies.
  const config = Config.getInstance();
  const filteredSurveys = filterSurveys(getActiveState(config.get()), config.get().user);
  config.update({ ...config.get(), filteredSurveys });
  Logger.getInstance().debug(
    `${filteredSurveys.length.toString()} surveys could be shown to current user on trigger: ${filteredSurveys.map((s) => s.id).join(", ")}`
  );
  return okVoid();
};

const RECOVERY_CHECK_INTERVAL_MS = 60_000;

/**
 * A failed refresh the server answered for good: a refusal, or any 4xx but 408 and 429 (a deleted or
 * unknown workspace answers 404, a bad ID 400). Asking again every minute cannot change that answer.
 * The network, timeouts, 408, 429 and 5xx stay retried; the SDK's own failures carry status 500.
 */
const isFinalFailure = ({ code, status }: NetworkError | ForbiddenError): boolean =>
  code === "forbidden" || (status >= 400 && status < 500 && status !== 408 && status !== 429);

let stopRecoveryCheck: (() => void) | null = null;

export const stopRecovery = (): void => {
  stopRecoveryCheck?.();
  stopRecoveryCheck = null;
};

/**
 * ENG-7620 #4: a failed refresh of saved state leaves the SDK not set up, with no error-state wait. The
 * 60 s check tries the refresh again every minute until it works or the server answers for good, so a mobile app recovers without
 * calling `setup` again. The old JS Core never started its checks after a failed refresh.
 */
const startRecoveryCheck = (target: TSetupTarget, always: boolean, onRecovered: () => void): void => {
  stopRecovery();
  const stopThisCheck = startRepeatingTimer(async () => {
    if (getIsSetup()) {
      stopRecovery();
      return;
    }
    Logger.getInstance().debug("Not set up: trying the saved state's refresh again.");
    const refreshed = await refreshSavedState(target, { always });
    // A newer setup replaced this check while the refresh was out; that setup completes on its own.
    if (stopRecoveryCheck !== stopThisCheck || getIsSetup()) return;
    if (!refreshed.ok) {
      if (isFinalFailure(refreshed.error)) stopRecovery();
      return;
    }
    stopRecovery();
    onRecovered();
  }, RECOVERY_CHECK_INTERVAL_MS);
  stopRecoveryCheck = stopThisCheck;
};

/**
 * Refreshes a kept saved state. When that fails, the SDK is not set up and the 60 s check tries again,
 * calling `onRecovered` once a retry works.
 */
export const setupFromSavedState = async (
  target: TSetupTarget,
  always: boolean,
  onRecovered: () => void
): Promise<Result<void, NetworkError | ForbiddenError>> => {
  let refreshed: Result<void, NetworkError | ForbiddenError>;
  try {
    refreshed = await refreshSavedState(target, { always });
  } catch (error) {
    refreshed = err({
      code: "network_error",
      message: error instanceof Error ? error.message : "Error during sync",
      status: 500,
      url: environmentUrl(target),
      responseMessage: "Unknown error",
    });
  }
  if (!refreshed.ok) {
    getExtensions().onRefreshFailed?.();
    // A final answer stays final, as on a first setup: only a transient failure gets the 60 s check.
    if (!isFinalFailure(refreshed.error)) startRecoveryCheck(target, always, onRecovered);
  }
  return refreshed;
};
