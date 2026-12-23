import { isDebugEnabled } from "@/bridge/host";
import { Config, hasSavedErrorState } from "@/lib/common/config";
import { FORMBRICKS_EVENTS, type TSetupFailedReason, emitFormbricksEvent } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { applyLegacyMigration, usersToCarry } from "@/lib/common/setup-legacy";
import { isFirstServer, noteFirstOrigin } from "@/lib/common/setup-origin";
import { type TSetupTarget, setupFromSavedState, stopRecovery } from "@/lib/common/setup-refresh";
import { getIsSetup, setIsSetup } from "@/lib/common/status";
import { filterSurveys, isNowExpired } from "@/lib/common/utils";
import { forgetClosedShows, hasOpenShows } from "@/lib/survey/show";
import { closeSurvey } from "@/lib/survey/widget";
import { DEFAULT_USER_STATE_NO_USER_ID, addUserStateExpiryCheckListener } from "@/lib/user/state";
import { UpdateQueue } from "@/lib/user/update-queue";
import { getActiveState, placeFetchedState } from "@/lib/workspace/active-state";
import {
  addWorkspaceStateExpiryCheckListener,
  fetchWorkspaceState,
  isWorkspaceStateShape,
} from "@/lib/workspace/state";
import { type TConfig, type TConfigInput, type TUserState, type TWorkspaceState } from "@/types/config";
import {
  type ForbiddenError,
  type InvalidInputError,
  type MissingFieldError,
  type MissingPersonError,
  type NetworkError,
  type Result,
  err,
  ok,
  okVoid,
} from "@/types/error";

const hasSurveyList = (state: unknown): boolean =>
  Array.isArray((state as Partial<TWorkspaceState> | null | undefined)?.data?.surveys);

/**
 * A broken saved Targeting list is dropped alone (ADR 0101): the `workspace` saved beside it and the
 * user's history stay, and setup reads `workspace` until its next fetch. It is held to the shape a fetched
 * one must have, since setup and the web build's cached-state hook read its action classes and settings.
 */
const dropBrokenTargeting = (saved: TConfig | undefined): TConfig | undefined => {
  const targeting = (saved as Partial<TConfig> | undefined)?.targeting;
  if (!saved || targeting === undefined || isWorkspaceStateShape(targeting)) return saved;
  const kept = { ...saved, targeting: undefined };
  Config.getInstance().update(kept);
  return kept;
};

/** Whether saved data has the parts setup reads; anything less is a clean start. */
const isUsableSavedState = (saved: TConfig): boolean => {
  const { workspace, targeting, user } = saved as Partial<TConfig>;
  return (
    hasSurveyList(targeting ?? workspace) &&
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

    const workspace = workspaceResponse.data.state;
    logger.debug(`Fetched ${workspace.data.surveys.length.toString()} surveys from the backend`);

    // An identified migrated user is identified again below, its history merged with the server's
    // (ENG-7620 #11). An anonymous Old SDK history stays on the device, with no `/user` call (ENG-7625 #2).
    const userState = migratedUser?.data.userId
      ? migratedUser
      : (oldSdkUser ?? DEFAULT_USER_STATE_NO_USER_ID);
    config.update({
      ...target,
      user: userState,
      // After the reset above: no `workspace` to keep.
      ...placeFetchedState(null, workspaceResponse.data),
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

  noteFirstOrigin(configInput.appUrl);
  return ok({ appUrl: configInput.appUrl, workspaceId: effectiveId });
};

type TSetupInput = TConfigInput | (TConfigInput & { userId: string; attributes: Record<string, string> });

/**
 * One server per run: the saved state, the queued user updates and the shell's checks all belong to the
 * first one, so a setup for another origin is refused. Another path on the same origin is the same server.
 */
export const setup = async (
  configInput: TSetupInput
): Promise<
  Result<void, MissingFieldError | NetworkError | ForbiddenError | MissingPersonError | InvalidInputError>
> => {
  try {
    // Inside the try: the bridge does not type-check `appUrl`, and a non-string one throws here.
    if (!isFirstServer(configInput.appUrl)) {
      const message = "The app URL changed. Restart the app to use the new server.";
      Logger.getInstance().error(message);
      announceSetupFailed("invalid_input");
      return err({ code: "invalid_input", message });
    }
    const result = await runSetup(configInput);
    if (!result.ok) announceSetupFailed(setupFailedReason(result.error.code));
    return result;
  } catch (error) {
    announceSetupFailed(setupFailedReason((error as { code?: unknown } | null)?.code));
    throw error;
  }
};

/**
 * Without this, a tag waiting for `setup_successful` waits forever when setup fails. Only when the SDK is
 * left not set up: a refused call while an earlier setup still runs ("already set up", another app URL) is
 * no failure for the host.
 */
const announceSetupFailed = (reason: TSetupFailedReason): void => {
  if (getIsSetup()) return;
  emitFormbricksEvent(FORMBRICKS_EVENTS.setupFailed, { reason });
};

const KNOWN_FAILURES: ReadonlySet<unknown> = new Set<TSetupFailedReason>([
  "missing_field",
  "invalid_input",
  "forbidden",
  "network_error",
]);

const setupFailedReason = (code: unknown): TSetupFailedReason =>
  KNOWN_FAILURES.has(code) ? (code as TSetupFailedReason) : "unknown";

const runSetup = async (
  configInput: TSetupInput
): Promise<Result<void, MissingFieldError | NetworkError | ForbiddenError | MissingPersonError>> => {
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
  if (errorState === "skip") {
    announceSetupFailed("error_state");
    return okVoid();
  }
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

  existingConfig = dropBrokenTargeting(existingConfig);
  if (existingConfig && keepsSavedState(existingConfig, target)) {
    logger.debug("Configuration fits setup parameters.");

    // Web build: shows the cached state's creatives right away; a failed refresh below takes them off.
    getExtensions().onCachedStateLoaded?.();

    const refreshed = await setupFromSavedState(target, force || isDebug, () => completeSetup(target));
    if (!refreshed.ok) return refreshed;
  } else {
    // Every show from earlier in this run belongs to the state thrown away, even when a failed forced
    // refresh already left the SDK not set up. An open show means a config is loaded, which closeSurvey reads.
    // Forgotten after the close, which ends an open Pop-up's show and so keeps it as closed.
    if (wasSetUp || hasOpenShows()) closeSurvey();
    forgetClosedShows();
    await setupFromScratch(target, configInput, usersToCarry(existingConfig, changed, target));
  }

  completeSetup(target);
  return okVoid();
};

export const tearDown = (): void => {
  const logger = Logger.getInstance();
  const appConfig = Config.getInstance();

  const filteredSurveys = filterSurveys(getActiveState(appConfig.get()), DEFAULT_USER_STATE_NO_USER_ID);

  logger.debug("Setting user state to default");

  // ENG-7620 #12: `logout` (and a user switch) also drops the updates still waiting to go out.
  UpdateQueue.getInstance().clearUpdates();

  // clear the user state and set it to the default value
  appConfig.update({
    ...appConfig.get(),
    user: DEFAULT_USER_STATE_NO_USER_ID,
    filteredSurveys,
  });

  // After the close: closing an open Pop-up ends its survey's show, which keeps it as closed.
  closeSurvey();
  forgetClosedShows();
  getExtensions().onUserReset?.();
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
      expiresAt: new Date(Date.now() + 10 * 60000), // 10 minutes in the future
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
