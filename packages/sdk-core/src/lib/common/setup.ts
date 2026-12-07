import { isDebugEnabled } from "@/bridge/host";
import { startRepeatingTimer } from "@/bridge/timers";
import { Config, hasSavedErrorState } from "@/lib/common/config";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { getUntiedOldSdkUser } from "@/lib/common/old-sdk-data";
import { getIsSetup, setIsSetup } from "@/lib/common/status";
import { filterSurveys, isNowExpired } from "@/lib/common/utils";
import { closeSurvey } from "@/lib/survey/widget";
import { DEFAULT_USER_STATE_NO_USER_ID, addUserStateExpiryCheckListener } from "@/lib/user/state";
import { UpdateQueue } from "@/lib/user/update-queue";
import { addWorkspaceStateExpiryCheckListener, fetchWorkspaceState } from "@/lib/workspace/state";
import { type TConfig, type TConfigInput, type TLegacyConfig, type TUserState } from "@/types/config";
import {
  type InvalidInputError,
  type MissingFieldError,
  type MissingPersonError,
  type NetworkError,
  type Result,
  err,
  ok,
  okVoid,
} from "@/types/error";

/**
 * Upgrades a saved config from before the workspace rename (`environmentId → workspaceId`). Reads the
 * config `start.saved` loaded; the old JS Core read `localStorage` itself.
 */
const migrateLocalStorage = (config: Config): { changed: boolean; newState?: TLegacyConfig } => {
  const existingConfig = config.peek() as TLegacyConfig | null;

  if (existingConfig) {
    let parsedConfig = existingConfig;
    let changed = false;

    // Migrate intermediate format: environmentId → workspaceId, environment → workspace
    if (parsedConfig.environmentId ?? parsedConfig.environment) {
      const { environmentId, environment, ...rest } = parsedConfig;
      const workspace = environment
        ? (() => {
            const envData = environment.data as unknown as Record<string, unknown>;
            const migratedData = { ...envData };

            if (migratedData.project) {
              migratedData.settings = migratedData.project;
              delete migratedData.project;
            }

            if (migratedData.workspace) {
              migratedData.settings = migratedData.workspace;
              delete migratedData.workspace;
            }
            return { ...environment, data: migratedData };
          })()
        : undefined;

      parsedConfig = {
        ...rest,
        workspaceId: environmentId ?? (rest as unknown as TConfig).workspaceId,
        ...(workspace && { workspace }),
      } as TLegacyConfig;
      changed = true;
    }

    if (changed) {
      return { changed: true, newState: parsedConfig };
    }
  }

  return { changed: false };
};

/**
 * Rebuild a legacy `user` into a complete `TUserState`.
 *
 * A legacy blob is unchecked JSON: `data` can be absent, or present with missing fields or wrong
 * types. Spreading it over the default is not enough on its own — a spread only fills keys that are
 * absent, so a stored `displays: null` would win over the default and reach `filterSurveys`, which
 * calls `.filter` on it. The three fields it destructures as arrays are therefore type-checked.
 *
 * A repaired state is marked already-expired rather than trusted, because a half-empty one is not
 * merely incomplete, it is wrong: an identified user completed to `segments: []` is filtered down
 * to no surveys at all. Expiring it makes setup re-sync instead of rendering nothing.
 */
const completeLegacyUserState = (legacyUser: TLegacyConfig["user"]): TUserState => {
  const legacyData = legacyUser?.data;

  if (!legacyData) {
    return DEFAULT_USER_STATE_NO_USER_ID;
  }

  const defaults = DEFAULT_USER_STATE_NO_USER_ID.data;
  const wasRepaired =
    !Array.isArray(legacyData.segments) ||
    !Array.isArray(legacyData.displays) ||
    !Array.isArray(legacyData.responses);

  return {
    // `new Date(0)` reads as expired wherever `expiresAt` is checked, which is what forces the sync.
    expiresAt: wasRepaired ? new Date(0) : (legacyUser.expiresAt ?? null),
    data: {
      ...defaults,
      ...legacyData,
      segments: Array.isArray(legacyData.segments) ? legacyData.segments : defaults.segments,
      displays: Array.isArray(legacyData.displays) ? legacyData.displays : defaults.displays,
      responses: Array.isArray(legacyData.responses) ? legacyData.responses : defaults.responses,
    },
  };
};

/** Where setup takes the SDK: the workspace and app URL the `setup` command names. */
interface TSetupTarget {
  appUrl: string;
  workspaceId: string;
}

const environmentUrl = ({ appUrl, workspaceId }: TSetupTarget): string =>
  `${appUrl}/api/v1/client/${workspaceId}/environment`;

/** Whether saved data has the parts setup reads; anything less is a clean start. */
const isUsableSavedState = (saved: TConfig): boolean => {
  const { workspace, user } = saved as Partial<TConfig>;
  return (
    typeof workspace?.data === "object" &&
    Array.isArray(workspace.data.surveys) &&
    typeof user?.data === "object" &&
    Array.isArray(user.data.segments) &&
    Array.isArray(user.data.displays) &&
    Array.isArray(user.data.responses)
  );
};

/**
 * Whether setup keeps the saved workspace and user (ENG-7620 #15). Only for the same workspace and app
 * URL: the next start with different values is a clean start, which throws both away. The one exception,
 * the first setup after a storage migration (spec section 4), is in the clean start: it keeps the untied
 * Old SDK user (`getUntiedOldSdkUser`).
 */
const keepsSavedState = (saved: TConfig, target: TSetupTarget): boolean =>
  isUsableSavedState(saved) && saved.workspaceId === target.workspaceId && saved.appUrl === target.appUrl;

const refreshWorkspace = async (
  target: TSetupTarget,
  always: boolean
): Promise<Result<void, NetworkError>> => {
  const logger = Logger.getInstance();
  const config = Config.getInstance();
  if (!always && !isNowExpired(new Date(config.get().workspace.expiresAt))) return okVoid();

  logger.debug(always ? "Refetching workspace state" : "Workspace state expired. Syncing.");
  const workspaceResponse = await fetchWorkspaceState(target);
  if (!workspaceResponse.ok) {
    logger.error(
      `Error fetching workspace state: ${workspaceResponse.error.code} (status ${workspaceResponse.error.status.toString()})`
    );
    return err({
      code: "network_error",
      message: "Error fetching workspace state",
      status: 500,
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
  const workspace = workspaceResponse.data;
  logger.debug(`Fetched ${workspace.data.surveys.length.toString()} surveys from the backend`);
  config.update({ ...current, workspace });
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
): Promise<Result<void, NetworkError>> => {
  const workspace = await refreshWorkspace(target, always);
  if (!workspace.ok) return workspace;
  const user = await refreshUser(target, always);
  if (!user.ok) return user;

  // Filtered again even when nothing expired: the saved list may predate the rules this SDK Core applies.
  const config = Config.getInstance();
  const filteredSurveys = filterSurveys(config.get().workspace, config.get().user);
  config.update({ ...config.get(), filteredSurveys });
  Logger.getInstance().debug(
    `${filteredSurveys.length.toString()} surveys could be shown to current user on trigger: ${filteredSurveys.map((s) => s.id).join(", ")}`
  );
  return okVoid();
};

const RECOVERY_CHECK_INTERVAL_MS = 60_000;

let stopRecoveryCheck: (() => void) | null = null;

const stopRecovery = (): void => {
  stopRecoveryCheck?.();
  stopRecoveryCheck = null;
};

/** From here on the SDK is set up: the two 60 s checks run, and the host hears it once. */
const completeSetup = (target: TSetupTarget): void => {
  const logger = Logger.getInstance();
  // The two 60 s expiry checks. The page listeners, the live region and the renderer prefetch the old
  // JS Core added here belong to the web shell.
  logger.debug("Adding event listeners");
  addWorkspaceStateExpiryCheckListener();
  addUserStateExpiryCheckListener();

  setIsSetup(true);
  logger.debug("Set up complete");

  // The readiness signal (ENG-1846): a consent-gated setup means `window.formbricks` may not exist
  // at page load, so a GTM tag firing `setEmbeddedData` on page load silently drops its value — the
  // host triggers on this event instead. Emitted only where a setup completes: the "already set up"
  // and error-state returns never reach it, so a repeated `setup()` call cannot double-fire the host's
  // tags. The target, not the saved config: it is what this setup just ran with.
  emitFormbricksEvent(FORMBRICKS_EVENTS.setupSuccessful, { workspaceId: target.workspaceId });
};

/**
 * ENG-7620 #4: a failed refresh of saved state leaves the SDK not set up, with no error-state wait. The
 * 60 s check tries the refresh again every minute until it works, so a mobile app recovers without
 * calling `setup` again. The old JS Core never started its checks after a failed refresh.
 */
const startRecoveryCheck = (target: TSetupTarget, always: boolean): void => {
  stopRecovery();
  const stopThisCheck = startRepeatingTimer(async () => {
    if (getIsSetup()) {
      stopRecovery();
      return;
    }
    Logger.getInstance().debug("Not set up: trying the saved state's refresh again.");
    const refreshed = await refreshSavedState(target, { always });
    // A newer setup replaced this check while the refresh was out; that setup completes on its own.
    if (!refreshed.ok || stopRecoveryCheck !== stopThisCheck || getIsSetup()) return;
    stopRecovery();
    completeSetup(target);
  }, RECOVERY_CHECK_INTERVAL_MS);
  stopRecoveryCheck = stopThisCheck;
};

/** No usable saved state for this target: fetch the workspace, then identify the user setup named. */
const setupFromScratch = async (
  target: TSetupTarget,
  configInput: TConfigInput | (TConfigInput & { userId: string; attributes: Record<string, string> }),
  { migratedUser, oldSdkUser }: { migratedUser: TUserState | null; oldSdkUser: TUserState | null }
): Promise<void> => {
  const logger = Logger.getInstance();
  const config = Config.getInstance();
  logger.debug("No valid configuration found. Resetting config and creating new one.");
  config.resetConfig();
  // A clean start throws the saved user away, and with it the updates still queued for it.
  UpdateQueue.getInstance().clearUpdates();
  logger.debug("Syncing.");

  try {
    const workspaceResponse = await fetchWorkspaceState(target);

    if (!workspaceResponse.ok) {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- the catch below feeds this structured ApiErrorResponse (code/status) to handleErrorOnFirstSetup
      throw workspaceResponse.error;
    }

    const workspace = workspaceResponse.data;
    logger.debug(`Fetched ${workspace.data.surveys.length.toString()} surveys from the backend`);

    // An identified migrated user is identified again below, its history merged with the server's
    // (ENG-7620 #11). An anonymous Old SDK history stays on the device, with no `/user` call (ENG-7625 #2).
    const userState = migratedUser?.data.userId
      ? migratedUser
      : (oldSdkUser ?? DEFAULT_USER_STATE_NO_USER_ID);
    config.update({
      ...target,
      user: userState,
      workspace,
      filteredSurveys: filterSurveys(workspace, userState),
    });

    const setupUserId = "userId" in configInput && configInput.userId ? configInput.userId : null;
    const userId = setupUserId ?? migratedUser?.data.userId ?? null;

    // ENG-7620 #8 and #13: a user setup names is identified through the update queue before setup
    // completes; a failed `/user` still counts as set up, with an anonymous user.
    if (userId) {
      const updateQueue = UpdateQueue.getInstance();
      updateQueue.updateUserId(userId);
      // Attributes only ever come from the setup call, never from the migrated state.
      if (setupUserId && "attributes" in configInput) updateQueue.updateAttributes(configInput.attributes);

      if (!(await updateQueue.processUpdates({ now: true }))) {
        logger.error("Error updating user state");
        // The migration is one-shot: the config just written no longer looks legacy, so this id is gone
        // for good if it is not kept now. Keep the migrated state, expired, so the next load retries the
        // sync instead of stranding the user as anonymous.
        const fallback =
          !setupUserId && migratedUser
            ? { ...migratedUser, expiresAt: new Date(0) }
            : DEFAULT_USER_STATE_NO_USER_ID;
        config.update({
          ...config.get(),
          user: fallback,
          filteredSurveys: filterSurveys(workspace, fallback),
        });
      }
    }

    const surveyIds = config.get().filteredSurveys.map((s) => s.id);
    logger.debug(
      `${surveyIds.length.toString()} surveys could be shown to current user on trigger: ${surveyIds.join(", ")}`
    );
  } catch (e) {
    await handleErrorOnFirstSetup(e as { code: string; status?: number }, oldSdkUser);
  }
};

/** Upgrades saved data from before the workspace rename, if that's what was saved. Returns whether it did. */
const applyLegacyMigration = (config: Config): boolean => {
  const { changed, newState } = migrateLocalStorage(config);
  if (!changed) return false;

  config.resetConfig();
  // Persist the migrated state for every legacy config, identified or not. `resetConfig()` has just
  // wiped storage, so skipping the write leaves no config at all and the fresh-setup path would silently
  // downgrade an identified user to anonymous.
  if (newState) {
    config.update({ ...newState, user: completeLegacyUserState(newState.user) });
  }
  return true;
};

/**
 * What a saved error state means for this setup: `"skip"` while it lasts, `"ignore"` in debug mode
 * (ENG-7620 #4: debug mode skips it), `"continue"` once it has run out or when there is none.
 * iOS/Android `force` skips it too, but keeps the saved data: its untied Old SDK user carries over.
 */
const checkErrorState = (
  saved: TConfig | undefined,
  isDebug: boolean,
  force: boolean
): "skip" | "ignore" | "continue" => {
  const logger = Logger.getInstance();
  // Read loosely: saved data that has no status has no error.
  const savedStatus = (saved as Partial<TConfig> | undefined)?.status;
  if (force || savedStatus?.value !== "error") return "continue";

  if (isDebug) {
    // The old JS Core reset the config here and then returned without setting up, while saying it
    // continued.
    logger.debug("Formbricks is in error state, but debug mode is active. Resetting config and continuing.");
    return "ignore";
  }

  logger.error("Formbricks was set to an error state.");
  const { expiresAt } = savedStatus;
  if (expiresAt && !isNowExpired(new Date(expiresAt))) {
    logger.error("Error state is not expired, skipping initialization");
    return "skip";
  }
  logger.error("Error state is expired. Continuing with initialization.");
  return "continue";
};

/**
 * The scheme, host and port of an app URL, without `URL` (not in the runtime baseline). A default port is
 * dropped, as `URL` would: `https://x:443` is `https://x`.
 */
const originOf = (appUrl: string): string =>
  (/^[^:/?#]+:\/\/[^/?#]*/.exec(appUrl)?.[0] ?? appUrl)
    .toLowerCase()
    .replace(/^(https:.*):443$|^(http:.*):80$/, "$1$2");

/** The origin of the first setup this SDK Core ran, set up or not. A new run starts a new SDK Core. */
let firstOrigin: string | null = null;

/** The workspace and app URL setup names, or the field that's missing. */
const resolveTarget = (configInput: TConfigInput): Result<TSetupTarget, MissingFieldError> => {
  const logger = Logger.getInstance();
  // Resolve effective ID: prefer workspaceId, fall back to environmentId
  // eslint-disable-next-line typescript/no-deprecated -- reading the backward-compatible alias is the point
  const effectiveId = configInput.workspaceId ?? configInput.environmentId;

  if (!effectiveId) {
    logger.debug("No workspaceId or environmentId provided");
    return err({ code: "missing_field", field: "workspaceId" });
  }

  // eslint-disable-next-line typescript/no-deprecated -- warns callers still passing the alias
  if (configInput.environmentId && !configInput.workspaceId) {
    logger.debug(
      "environmentId is deprecated and will be removed in a future version. Please use workspaceId instead."
    );
  }

  if (!configInput.appUrl) {
    logger.debug("No appUrl provided");
    return err({ code: "missing_field", field: "appUrl" });
  }

  firstOrigin ??= originOf(configInput.appUrl);
  return ok({ appUrl: configInput.appUrl, workspaceId: effectiveId });
};

/** Refreshes a kept saved state. When that fails, the SDK is not set up and the 60 s check tries again. */
const setupFromSavedState = async (
  target: TSetupTarget,
  always: boolean
): Promise<Result<void, NetworkError>> => {
  let refreshed: Result<void, NetworkError>;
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
    startRecoveryCheck(target, always);
  }
  return refreshed;
};

/**
 * The users a clean start carries over. A migrated legacy config reaches the clean start whenever it
 * carried no workspace state to reuse; it can still carry an identified user. Scoped to the config the
 * migration just wrote: another workspace or app URL is another integration, and its user must not be
 * carried across. Untied Old SDK data (ENG-7625 #4) is carried the same way, but for whatever workspace
 * and app URL this setup names.
 */
const usersToCarry = (
  saved: TConfig | undefined,
  migratedLegacyConfig: boolean,
  target: TSetupTarget
): { migratedUser: TUserState | null; oldSdkUser: TUserState | null } => {
  const oldSdkUser = getUntiedOldSdkUser(saved);
  const migratedUser =
    migratedLegacyConfig && saved?.workspaceId === target.workspaceId && saved.appUrl === target.appUrl
      ? saved.user
      : oldSdkUser;
  return { migratedUser, oldSdkUser };
};

type TSetupInput = TConfigInput | (TConfigInput & { userId: string; attributes: Record<string, string> });

/**
 * One server per run: the saved state, the queued user updates and the shell's checks all belong to the
 * first one, so a setup for another origin is refused. Another path on the same origin is the same server.
 */
export const setup = async (
  configInput: TSetupInput
): Promise<Result<void, MissingFieldError | NetworkError | MissingPersonError | InvalidInputError>> => {
  const { appUrl } = configInput;
  if (firstOrigin === null || !appUrl || originOf(appUrl) === firstOrigin) return runSetup(configInput);
  const message = "The app URL changed. Restart the app to use the new server.";
  Logger.getInstance().error(message);
  return err({ code: "invalid_input", message });
};

const runSetup = async (
  configInput: TSetupInput
): Promise<Result<void, MissingFieldError | NetworkError | MissingPersonError>> => {
  const isDebug = isDebugEnabled();
  const logger = Logger.getInstance();

  if (isDebug) {
    logger.configure({ logLevel: "debug" });
  }

  const config = Config.getInstance();
  const changed = applyLegacyMigration(config);

  const force = configInput.force === true;

  // ENG-7620 #15: a second setup in the same run is ignored, unless iOS/Android `force` asks for it.
  if (getIsSetup() && !force) {
    logger.debug("Already set up, skipping setup.");
    return okVoid();
  }

  // Web build: counts the page before anything that can wait or bail out.
  getExtensions().onSetupStarted?.();

  let existingConfig = config.peek() ?? undefined;
  logger.debug(existingConfig ? "Found existing configuration." : "No existing configuration found.");

  const errorState = checkErrorState(existingConfig, isDebug, force);
  if (errorState === "skip") return okVoid();
  if (errorState === "ignore") existingConfig = undefined;

  logger.debug("Start setup");

  const resolved = resolveTarget(configInput);
  if (!resolved.ok) return resolved;
  const target = resolved.data;

  // A new setup replaces a recovery an earlier one started; a forced one starts over from not set up.
  stopRecovery();
  const wasSetUp = getIsSetup();
  if (wasSetUp) {
    logger.debug("Setting up again: force");
    setIsSetup(false);
  }

  if (existingConfig && keepsSavedState(existingConfig, target)) {
    logger.debug("Configuration fits setup parameters.");

    // Web build: shows the cached state's creatives right away; a failed refresh below takes them off.
    getExtensions().onCachedStateLoaded?.();

    const refreshed = await setupFromSavedState(target, force || isDebug);
    if (!refreshed.ok) return refreshed;
  } else {
    // A forced clean start can find a survey on screen; it belongs to the state thrown away.
    if (wasSetUp) closeSurvey();
    await setupFromScratch(target, configInput, usersToCarry(existingConfig, changed, target));
  }

  completeSetup(target);
  return okVoid();
};

export const tearDown = (): void => {
  const logger = Logger.getInstance();
  const appConfig = Config.getInstance();

  const { workspace } = appConfig.get();
  const filteredSurveys = filterSurveys(workspace, DEFAULT_USER_STATE_NO_USER_ID);

  logger.debug("Setting user state to default");

  // ENG-7620 #12: `logout` (and a user switch) also drops the updates still waiting to go out.
  UpdateQueue.getInstance().clearUpdates();

  // clear the user state and set it to the default value
  appConfig.update({
    ...appConfig.get(),
    user: DEFAULT_USER_STATE_NO_USER_ID,
    filteredSurveys,
  });

  closeSurvey();
};

/** For iOS `cleanup`: drops a saved error state, and the user it holds, so the next setup starts fresh. */
export const dropSavedErrorState = (): void => {
  if (hasSavedErrorState()) Config.getInstance().resetConfig();
};

/** Logs the code and status only: the server's message is response-body text, which no log line holds (ENG-7729). */
export const handleErrorOnFirstSetup = (
  e: { code: string; status?: number },
  oldSdkUser: TUserState | null = null
): Promise<never> => {
  const logger = Logger.getInstance();

  const status = e.status === undefined ? "" : ` (status ${e.status.toString()})`;
  if (e.code === "forbidden") {
    logger.error(`Authorization error${status}: check the workspace ID and app URL.`);
  } else {
    logger.error(`Error during first setup: ${e.code}${status}. Please try again later.`);
  }

  // put formbricks in error state (by saving a new config) and throw error
  const initialErrorConfig: Partial<TConfig> = {
    status: {
      value: "error",
      expiresAt: new Date(new Date().getTime() + 10 * 60000), // 10 minutes in the future
    },
    // Untied Old SDK data stays for the next start: the shell writes its migration marker on this save.
    ...(oldSdkUser ? { user: oldSdkUser } : {}),
  };

  const config = Config.getInstance();
  config.saveErrorState(initialErrorConfig);
  // The shell writes its migration marker on this save and never hands the Old SDK data over again, so
  // the user has to stay in memory too: a second setup in this run would otherwise start without it.
  if (oldSdkUser) config.loadOldSdkUser(oldSdkUser);

  // The code tells the shell why (`forbidden` or `network_error`) in the command's answer.
  throw Object.assign(new Error("Could not set up formbricks"), {
    code: e.code === "forbidden" ? "forbidden" : "network_error",
  });
};
