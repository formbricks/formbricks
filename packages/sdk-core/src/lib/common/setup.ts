import { isDebugEnabled, sendToShell } from "@/bridge/host";
import { Config } from "@/lib/common/config";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { getExtensions } from "@/lib/common/extensions";
import { Logger } from "@/lib/common/logger";
import { getUntiedOldSdkUser } from "@/lib/common/old-sdk-data";
import { getIsSetup, setIsSetup } from "@/lib/common/status";
import { filterSurveys, isNowExpired } from "@/lib/common/utils";
import { closeSurvey } from "@/lib/survey/widget";
import { DEFAULT_USER_STATE_NO_USER_ID, addUserStateExpiryCheckListener } from "@/lib/user/state";
import { sendUpdatesToBackend } from "@/lib/user/update";
import { addWorkspaceStateExpiryCheckListener, fetchWorkspaceState } from "@/lib/workspace/state";
import {
  type TConfig,
  type TConfigInput,
  type TLegacyConfig,
  type TUserState,
  type TWorkspaceState,
} from "@/types/config";
import {
  type MissingFieldError,
  type MissingPersonError,
  type NetworkError,
  type Result,
  err,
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

// Moved as it was from the old JS Core, where its size was held back by a gzip budget; splitting it
// up belongs to its own change. The rule reports on the arrow's line, so a block disable.
/* eslint-disable sonarjs/cognitive-complexity -- moved unchanged from the old JS Core, see above */
export const setup = async (
  configInput: TConfigInput | (TConfigInput & { userId: string; attributes: Record<string, string> })
): Promise<Result<void, MissingFieldError | NetworkError | MissingPersonError>> => {
  const isDebug = isDebugEnabled();
  const logger = Logger.getInstance();

  if (isDebug) {
    logger.configure({ logLevel: "debug" });
  }

  let config = Config.getInstance();

  const { changed, newState } = migrateLocalStorage(config);

  if (changed) {
    config.resetConfig();
    config = Config.getInstance();

    // Persist the migrated state for every legacy config, identified or not. `resetConfig()` has
    // just wiped storage, so skipping the write leaves no config at all and the fresh-setup path
    // below would silently downgrade an identified user to anonymous.
    if (newState) {
      config.update({ ...newState, user: completeLegacyUserState(newState.user) });
    }
  }

  if (getIsSetup()) {
    logger.debug("Already set up, skipping setup.");
    return okVoid();
  }

  // Web build: counts the page before anything that can wait or bail out.
  getExtensions().onSetupStarted?.();

  let existingConfig: TConfig | undefined;
  try {
    existingConfig = config.get();
    logger.debug("Found existing configuration.");
  } catch {
    logger.debug("No existing configuration found.");
  }

  // formbricks is in error state, skip setup
  if (existingConfig?.status.value === "error") {
    if (isDebug) {
      logger.debug(
        "Formbricks is in error state, but debug mode is active. Resetting config and continuing."
      );
      config.resetConfig();
      return okVoid();
    }

    logger.error("Formbricks was set to an error state.");

    const expiresAt = existingConfig.status.expiresAt;

    if (expiresAt && !isNowExpired(new Date(expiresAt))) {
      logger.error("Error state is not expired, skipping initialization");
      return okVoid();
    }
    logger.error("Error state is expired. Continuing with initialization.");
  }

  logger.debug("Start setup");

  // Resolve effective ID: prefer workspaceId, fall back to environmentId
  // eslint-disable-next-line typescript/no-deprecated -- reading the backward-compatible alias is the point
  const effectiveId = configInput.workspaceId ?? configInput.environmentId;

  if (!effectiveId) {
    logger.debug("No workspaceId or environmentId provided");
    return err({
      code: "missing_field",
      field: "workspaceId",
    });
  }

  // eslint-disable-next-line typescript/no-deprecated -- warns callers still passing the alias
  if (configInput.environmentId && !configInput.workspaceId) {
    logger.debug(
      "environmentId is deprecated and will be removed in a future version. Please use workspaceId instead."
    );
  }

  if (!configInput.appUrl) {
    logger.debug("No appUrl provided");

    return err({
      code: "missing_field",
      field: "appUrl",
    });
  }

  if (
    existingConfig?.workspace &&
    existingConfig.workspaceId === effectiveId &&
    existingConfig.appUrl === configInput.appUrl
  ) {
    logger.debug("Configuration fits setup parameters.");
    let isWorkspaceStateExpired = false;
    let isUserStateExpired = false;

    const workspaceExpiresAt = new Date(existingConfig.workspace.expiresAt);

    if (isNowExpired(workspaceExpiresAt)) {
      logger.debug("Workspace state expired. Syncing.");
      isWorkspaceStateExpired = true;
    }

    if (existingConfig.user.expiresAt && isNowExpired(new Date(existingConfig.user.expiresAt))) {
      logger.debug("User state expired. Syncing.");
      isUserStateExpired = true;
    }

    // Web build: shows the cached state's creatives right away; a failed refresh below takes them off.
    getExtensions().onCachedStateLoaded?.();

    try {
      // fetch the workspace state (if expired)
      let workspace: TWorkspaceState = existingConfig.workspace;
      let userState: TUserState = existingConfig.user;

      if (isWorkspaceStateExpired || isDebug) {
        if (isDebug) {
          logger.debug("Debug mode is active, refetching workspace state");
        }

        const workspaceResponse = await fetchWorkspaceState({
          appUrl: configInput.appUrl,
          workspaceId: effectiveId,
        });

        if (workspaceResponse.ok) {
          workspace = workspaceResponse.data;
          logger.debug(`Fetched ${workspace.data.surveys.length.toString()} surveys from the backend`);
        } else {
          logger.error(
            `Error fetching workspace state: ${workspaceResponse.error.code} - ${workspaceResponse.error.responseMessage ?? ""}`
          );
          getExtensions().onRefreshFailed?.();
          return err({
            code: "network_error",
            message: "Error fetching workspace state",
            status: 500,
            url: `${configInput.appUrl}/api/v1/client/${effectiveId}/environment`,
            responseMessage: workspaceResponse.error.message,
          });
        }
      }

      if (isUserStateExpired || isDebug) {
        // If the existing person state (expired) has a userId, we need to fetch the person state
        // If the existing person state (expired) has no userId, we need to set the person state to the default

        if (isDebug) {
          logger.debug("Debug mode is active, refetching user state");
        }

        if (userState.data.userId) {
          const updatesResponse = await sendUpdatesToBackend({
            appUrl: configInput.appUrl,
            workspaceId: effectiveId,
            updates: {
              userId: userState.data.userId,
            },
          });

          if (updatesResponse.ok) {
            userState = updatesResponse.data.state;
          } else {
            logger.error(
              `Error updating user state: ${updatesResponse.error.code} - ${updatesResponse.error.responseMessage ?? ""}`
            );
            getExtensions().onRefreshFailed?.();
            return err({
              code: "network_error",
              message: "Error updating user state",
              status: 500,
              url: `${configInput.appUrl}/api/v1/client/${effectiveId}/update/contacts/${userState.data.userId}`,
              responseMessage: "Unknown error",
            });
          }
        } else if (!isDebug) {
          userState = DEFAULT_USER_STATE_NO_USER_ID;
        }
      }

      // filter the workspace state wrt the person state
      const filteredSurveys = filterSurveys(workspace, userState);

      // update the appConfig with the new filtered surveys and person state
      config.update({
        ...existingConfig,
        workspace,
        user: userState,
        filteredSurveys,
      });

      const surveyIds = filteredSurveys.map((s) => s.id);
      logger.debug(
        `${surveyIds.length.toString()} surveys could be shown to current user on trigger: ${surveyIds.join(", ")}`
      );
    } catch {
      logger.debug("Error during sync. Please try again.");
    }
  } else {
    // ENG-7625 #4: Old SDK data no setup has tied to a workspace yet is kept for whatever this setup names.
    const oldSdkUser = getUntiedOldSdkUser(existingConfig);
    logger.debug("No valid configuration found. Resetting config and creating new one.");
    config.resetConfig();
    logger.debug("Syncing.");

    // During setup, if we don't have a valid config, we need to fetch the workspace state
    // but not the person state, we can set it to the default value.
    // The person state will be fetched when the `setUserId` method is called.

    try {
      const workspaceResponse = await fetchWorkspaceState({
        appUrl: configInput.appUrl,
        workspaceId: effectiveId,
      });

      if (!workspaceResponse.ok) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the catch below feeds this structured ApiErrorResponse (code/responseMessage) to handleErrorOnFirstSetup
        throw workspaceResponse.error;
      }

      let userState: TUserState = DEFAULT_USER_STATE_NO_USER_ID;

      // A migrated legacy config reaches this branch whenever it carried no workspace state to
      // reuse. It can still carry an identified user, so fall back to that id when setup was not
      // given one — otherwise the migration would turn an identified user into an anonymous one.
      // Scoped to the config the migration just wrote: another workspace or app URL is another
      // integration, and its user must not be carried across. Untied Old SDK data is carried the same
      // way, but for whatever workspace and app URL this setup names.
      const migratedUser =
        changed && existingConfig?.workspaceId === effectiveId && existingConfig.appUrl === configInput.appUrl
          ? existingConfig.user
          : oldSdkUser;
      const setupUserId = "userId" in configInput && configInput.userId ? configInput.userId : null;
      const userId = setupUserId ?? migratedUser?.data.userId ?? null;

      if (userId) {
        const updatesResponse = await sendUpdatesToBackend({
          appUrl: configInput.appUrl,
          workspaceId: effectiveId,
          updates: {
            userId,
            // Attributes only ever come from the setup call, never from the migrated state.
            ...(setupUserId && "attributes" in configInput ? { attributes: configInput.attributes } : {}),
          },
        });

        if (updatesResponse.ok) {
          userState = updatesResponse.data.state;
        } else {
          logger.error(
            `Error updating user state: ${updatesResponse.error.code} - ${updatesResponse.error.responseMessage ?? ""}`
          );

          // The migration is one-shot: the config just written no longer looks legacy, so `changed`
          // is false on every later load and this id is gone for good if it is not kept now. Keep
          // the migrated state, expired, so the next load retries the sync instead of persisting
          // the default and stranding the user as anonymous.
          if (!setupUserId && migratedUser) {
            userState = { ...migratedUser, expiresAt: new Date(0) };
          }
        }
      } else if (oldSdkUser) {
        // An anonymous Old SDK history stays on the device, with no `/user` call (ENG-7625 #2).
        userState = oldSdkUser;
      }

      const workspace = workspaceResponse.data;
      logger.debug(`Fetched ${workspace.data.surveys.length.toString()} surveys from the backend`);
      const filteredSurveys = filterSurveys(workspace, userState);

      config.update({
        appUrl: configInput.appUrl,
        workspaceId: effectiveId,
        user: userState,
        workspace,
        filteredSurveys,
      });

      const surveyIds = filteredSurveys.map((s) => s.id);
      logger.debug(
        `${surveyIds.length.toString()} surveys could be shown to current user on trigger: ${surveyIds.join(", ")}`
      );
    } catch (e) {
      await handleErrorOnFirstSetup(e as { code: string; responseMessage: string }, oldSdkUser);
    }
  }

  // The two 60 s expiry checks. The page listeners, the live region and the renderer prefetch the old
  // JS Core added here belong to the web shell.
  logger.debug("Adding event listeners");
  addWorkspaceStateExpiryCheckListener();
  addUserStateExpiryCheckListener();

  setIsSetup(true);
  logger.debug("Set up complete");

  // The readiness signal (ENG-1846): a consent-gated setup means `window.formbricks` may not exist
  // at page load, so a GTM tag firing `setEmbeddedData` on page load silently drops its value — the
  // host triggers on this event instead. Emitted here, at the single point every *fresh* setup
  // converges on, and nowhere else: the "already set up" and missing-config early returns above
  // return `okVoid()` without reaching this line, so a repeated `setup()` call cannot double-fire
  // the host's tags.
  // `effectiveId`, not `config.get().workspaceId`: the input is what this setup just ran with, and
  // it is already resolved through the legacy `environmentId` shim above.
  emitFormbricksEvent(FORMBRICKS_EVENTS.setupSuccessful, { workspaceId: effectiveId });

  return okVoid();
};
/* eslint-enable sonarjs/cognitive-complexity */

export const tearDown = (): void => {
  const logger = Logger.getInstance();
  const appConfig = Config.getInstance();

  const { workspace } = appConfig.get();
  const filteredSurveys = filterSurveys(workspace, DEFAULT_USER_STATE_NO_USER_ID);

  logger.debug("Setting user state to default");

  // clear the user state and set it to the default value
  appConfig.update({
    ...appConfig.get(),
    user: DEFAULT_USER_STATE_NO_USER_ID,
    filteredSurveys,
  });

  closeSurvey();
};

export const handleErrorOnFirstSetup = (
  e: { code: string; responseMessage: string },
  oldSdkUser: TUserState | null = null
): Promise<never> => {
  const logger = Logger.getInstance();

  if (e.code === "forbidden") {
    logger.error(`Authorization error: ${e.responseMessage}`);
  } else {
    logger.error(`Error during first setup: ${e.code} - ${e.responseMessage}. Please try again later.`);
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

  // Saved straight to the shell, like the old JS Core wrote it straight to `localStorage`: the config in
  // memory stays empty, so this run is not set up, and the next start reads the error state.
  sendToShell({ type: "storage.save", value: JSON.stringify(initialErrorConfig) });

  // The code tells the shell why (`forbidden` or `network_error`) in the command's answer.
  throw Object.assign(new Error("Could not set up formbricks"), {
    code: e.code === "forbidden" ? "forbidden" : "network_error",
  });
};
