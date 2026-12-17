import { Config } from "@/lib/common/config";
import { JS_LOCAL_STORAGE_KEY } from "@/lib/common/constants";
import { startDebugSession } from "@/lib/common/debug";
import { addCleanupEventListeners, addEventListeners } from "@/lib/common/event-listeners";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { Logger } from "@/lib/common/logger";
import { getIsSetup, setIsSetup } from "@/lib/common/status";
import { filterSurveys, getIsDebug, isNowExpired, wrapThrows } from "@/lib/common/utils";
import { removeCreatives, showCachedCreatives } from "@/lib/creatives/creatives";
import { resetPageUrlCheck } from "@/lib/survey/no-code-action";
import { prefetchSurveysScriptIfEligible, setSurveysScriptPrefetchAllowed } from "@/lib/survey/prefetch";
import { addLiveRegionContainer, closeSurvey } from "@/lib/survey/widget";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { sendUpdatesToBackend } from "@/lib/user/update";
import { startVisitTracking } from "@/lib/visit/visit-tracking";
import { fetchWorkspaceState } from "@/lib/workspace/state";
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

// Reads the config `Config` already parsed from storage rather than parsing it a second time (ENG-3777).
const migrateLocalStorage = (config: Config): { changed: boolean; newState?: TLegacyConfig } => {
  let parsedConfig: TLegacyConfig | undefined;
  try {
    parsedConfig = config.get() as unknown as TLegacyConfig;
  } catch {
    // The one error `get()` throws: "config is null", nothing was stored, so there is nothing to migrate.
  }

  if (parsedConfig) {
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

// Splitting this into helpers (seven functions to get under 15) adds ~0.15 KB gz to the SDK every
// customer page loads, more than the headroom left under its budget (src/bundle-size.test.ts).
// The rule reports on the arrow's line, so a block disable rather than a next-line one.
/* eslint-disable sonarjs/cognitive-complexity -- held back by the js-core gzip budget, see above */
export const setup = async (
  configInput: TConfigInput | (TConfigInput & { userId: string; attributes: Record<string, string> })
): Promise<Result<void, MissingFieldError | NetworkError | MissingPersonError>> => {
  const isDebug = getIsDebug();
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

  // Count this page before anything that can wait or bail out: counting needs no network, and a
  // visitor who leaves before the workspace state arrives, or a page where Formbricks is in an error
  // state, still saw the page. Also before `addEventListeners`, so no trigger on this page is ever
  // checked against the previous page's visit.
  startVisitTracking();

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

    console.error("🧱 Formbricks - Formbricks was set to an error state.");

    const expiresAt = existingConfig.status.expiresAt;

    if (expiresAt && !isNowExpired(new Date(expiresAt))) {
      console.error("🧱 Formbricks - Error state is not expired, skipping initialization");
      return okVoid();
    }
    console.error("🧱 Formbricks - Error state is expired. Continuing with initialization.");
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

  // After the checks: the panel script comes from `appUrl`, and it is only ever injected once a page.
  if (isDebug) startDebugSession(configInput.appUrl);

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

    // Creatives from the cached state right away, expired or not, so an In page banner never waits for
    // the network; the page view after setup reconciles them with the refreshed state. A failed refresh
    // below takes them off again: the SDK is not set up then, so nothing would keep them current (no
    // dismiss, page view or action reaches them), and a creative paused since the state was cached
    // would stay up.
    showCachedCreatives();

    try {
      // fetch the workspace state (if expired)
      let workspace: TWorkspaceState = existingConfig.workspace;
      let userState: TUserState = existingConfig.user;

      const refetchWorkspace = isWorkspaceStateExpired || isDebug;
      const refetchUser = isUserStateExpired || isDebug;
      if (isDebug) {
        logger.debug("Debug mode is active, refetching workspace and user state");
      }

      // If the existing person state (expired) has a userId, we need to fetch the person state
      // If the existing person state (expired) has no userId, we need to set the person state to the default
      const expiredUserId = refetchUser ? userState.data.userId : null;

      // Both requests start together. The workspace result is awaited first, so a failed workspace
      // fetch is handled at once (and still wins over a failed user update) without waiting on the user.
      const workspaceRequest = refetchWorkspace
        ? fetchWorkspaceState({ appUrl: configInput.appUrl, workspaceId: effectiveId })
        : null;
      const userRequest = expiredUserId
        ? sendUpdatesToBackend({
            appUrl: configInput.appUrl,
            workspaceId: effectiveId,
            updates: { userId: expiredUserId },
          })
        : null;

      const workspaceResponse = await workspaceRequest;
      if (workspaceResponse) {
        if (workspaceResponse.ok) {
          workspace = workspaceResponse.data;
          logger.debug(`Fetched ${workspace.data.surveys.length.toString()} surveys from the backend`);
        } else {
          logger.error(
            `Error fetching workspace state: ${workspaceResponse.error.code} - ${workspaceResponse.error.responseMessage ?? ""}`
          );
          removeCreatives();
          return err({
            code: "network_error",
            message: "Error fetching workspace state",
            status: 500,
            url: new URL(`${configInput.appUrl}/api/v1/client/${effectiveId}/environment`),
            responseMessage: workspaceResponse.error.message,
          });
        }
      }

      const updatesResponse = await userRequest;
      if (updatesResponse) {
        if (updatesResponse.ok) {
          userState = updatesResponse.data.state;
        } else {
          logger.error(
            `Error updating user state: ${updatesResponse.error.code} - ${updatesResponse.error.responseMessage ?? ""}`
          );
          removeCreatives();
          return err({
            code: "network_error",
            message: "Error updating user state",
            status: 500,
            url: new URL(
              `${configInput.appUrl}/api/v1/client/${effectiveId}/update/contacts/${String(expiredUserId)}`
            ),
            responseMessage: "Unknown error",
          });
        }
      } else if (refetchUser && !isDebug) {
        userState = DEFAULT_USER_STATE_NO_USER_ID;
      }

      // filter the workspace state wrt the person state
      const filteredSurveys = filterSurveys(workspace, userState);

      // update the appConfig with the new filtered surveys and person state
      config.update({
        ...existingConfig,
        workspace,
        user: userState,
        filteredSurveys,
        // A refetched user state may carry values changed elsewhere (for example via the API), so the
        // record of what this SDK sent no longer tells what the backend has (ENG-7954).
        sentAttributes: isUserStateExpired || isDebug ? undefined : existingConfig.sentAttributes,
      });

      const surveyIds = filteredSurveys.map((s) => s.id);
      logger.debug(
        `${surveyIds.length.toString()} surveys could be shown to current user on trigger: ${surveyIds.join(", ")}`
      );
    } catch {
      logger.debug("Error during sync. Please try again.");
    }
  } else {
    logger.debug("No valid configuration found. Resetting config and creating new one.");
    config.resetConfig();
    logger.debug("Syncing.");

    // During setup, if we don't have a valid config, we need to fetch the workspace state
    // but not the person state, we can set it to the default value.
    // The person state will be fetched when the `setUserId` method is called.

    try {
      let userState: TUserState = DEFAULT_USER_STATE_NO_USER_ID;

      // A migrated legacy config reaches this branch whenever it carried no workspace state to
      // reuse. It can still carry an identified user, so fall back to that id when setup was not
      // given one — otherwise the migration would turn an identified user into an anonymous one.
      // Scoped to the config the migration just wrote: another workspace or app URL is another
      // integration, and its user must not be carried across.
      const migratedUser =
        changed && existingConfig?.workspaceId === effectiveId && existingConfig.appUrl === configInput.appUrl
          ? existingConfig.user
          : null;
      const setupUserId = "userId" in configInput && configInput.userId ? configInput.userId : null;
      const userId = setupUserId ?? migratedUser?.data.userId ?? null;

      // Both requests start together. The workspace result is awaited first, so a failed workspace
      // fetch fails the setup at once, whatever the user update returns.
      const workspaceRequest = fetchWorkspaceState({ appUrl: configInput.appUrl, workspaceId: effectiveId });
      const userRequest = userId
        ? sendUpdatesToBackend({
            appUrl: configInput.appUrl,
            workspaceId: effectiveId,
            updates: {
              userId,
              // Attributes only ever come from the setup call, never from the migrated state.
              ...(setupUserId && "attributes" in configInput ? { attributes: configInput.attributes } : {}),
            },
          })
        : null;

      const workspaceResponse = await workspaceRequest;
      if (!workspaceResponse.ok) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the catch below feeds this structured ApiErrorResponse (code/responseMessage) to handleErrorOnFirstSetup
        throw workspaceResponse.error;
      }

      const updatesResponse = await userRequest;
      if (updatesResponse) {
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
      await handleErrorOnFirstSetup(e as { code: string; responseMessage: string });
    }
  }

  logger.debug("Adding event listeners");
  addEventListeners();
  addCleanupEventListeners();

  // Mount the status live region now so assistive tech has registered it long before the
  // first survey announces its opening into it.
  addLiveRegionContainer();

  // Resource hints can fall back to default-src even when script-src-elem allows the renderer.
  // Strict hosts can skip this hint; a triggered survey still loads through the script path.
  setSurveysScriptPrefetchAllowed(configInput.prefetch !== false);
  prefetchSurveysScriptIfEligible();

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

  // clear the user state and set it to the default value. Written even if it matches what this tab last
  // saved: another tab may have identified a user since, and logout must not leave that user in storage.
  appConfig.update(
    {
      ...appConfig.get(),
      user: DEFAULT_USER_STATE_NO_USER_ID,
      filteredSurveys,
      // The next user starts without a record of sent attributes (ENG-7954).
      sentAttributes: undefined,
    },
    false
  );
  appConfig.save(true);
  // The anonymous visitor can be eligible for surveys the identified user was not.
  prefetchSurveysScriptIfEligible();

  closeSurvey();
  // The next visitor's page-view actions evaluate on the next page check, even on the same URL.
  resetPageUrlCheck();
};

export const handleErrorOnFirstSetup = (e: { code: string; responseMessage: string }): Promise<never> => {
  const logger = Logger.getInstance();

  if (e.code === "forbidden") {
    logger.error(`Authorization error: ${e.responseMessage}`);
  } else {
    logger.error(`Error during first setup: ${e.code} - ${e.responseMessage}. Please try again later.`);
  }

  // put formbricks in error state (by creating a new config) and throw error
  const initialErrorConfig: Partial<TConfig> = {
    status: {
      value: "error",
      expiresAt: new Date(new Date().getTime() + 10 * 60000), // 10 minutes in the future
    },
  };

  wrapThrows(() => {
    localStorage.setItem(JS_LOCAL_STORAGE_KEY, JSON.stringify(initialErrorConfig));
  })();

  throw new Error("Could not set up formbricks");
};

export const putFormbricksInErrorState = (formbricksConfig: Config): void => {
  const logger = Logger.getInstance();

  if (getIsDebug()) {
    logger.debug("Not putting formbricks in error state because debug mode is active (no error state)");
    return;
  }

  logger.debug("Putting formbricks in error state");
  // change formbricks status to error
  formbricksConfig.update({
    ...formbricksConfig.get(),
    status: {
      value: "error",
      expiresAt: new Date(new Date().getTime() + 10 * 60000), // 10 minutes in the future
    },
  });

  tearDown();
};
