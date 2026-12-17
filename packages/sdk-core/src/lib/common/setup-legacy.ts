import { type Config } from "@/lib/common/config";
import { getUntiedOldSdkUser } from "@/lib/common/old-sdk-data";
import { type TSetupTarget } from "@/lib/common/setup-refresh";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { type TConfig, type TLegacyConfig, type TUserState } from "@/types/config";

// What setup carries over from older saved data: the config from before the workspace rename, and the
// Old SDK's user.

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

/** Upgrades saved data from before the workspace rename, if that's what was saved. Returns whether it did. */
export const applyLegacyMigration = (config: Config): boolean => {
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
 * The users a clean start carries over. A migrated legacy config reaches the clean start whenever it
 * carried no workspace state to reuse; it can still carry an identified user. Scoped to the config the
 * migration just wrote: another workspace or app URL is another integration, and its user must not be
 * carried across. Untied Old SDK data (ENG-7625 #4) is carried the same way, but for whatever workspace
 * and app URL this setup names.
 */
export const usersToCarry = (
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
