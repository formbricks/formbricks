import { Logger } from "@/lib/common/logger";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import type { TConfig, TUserState } from "@/types/config";

/*
 * Old SDK data: the values an iOS or Android Old SDK saved on the device, handed over once by the shell as
 * `start.oldSdkData` (spec section 4, ENG-7625). The shell reads its old keys; SDK Core decides what they
 * become. Only the user part carries over. The old workspace and the old `expiresAt` were never passed,
 * so setup fetches the workspace again.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isIsoDate = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

/**
 * Turns `start.oldSdkData` into the user part of the saved data, or `null` when there is nothing to adopt.
 * A value that doesn't fit is skipped with a `warn` line, and the rest still comes over.
 *
 * With a `userId` the state is marked expired (`new Date(0)`), so the first setup syncs `/user` right away.
 * Without one it is the anonymous default: `expiresAt: null`, no `/user` call, the history stays on the device.
 */
export const adoptOldSdkData = (oldSdkData: unknown): TUserState | null => {
  if (!isRecord(oldSdkData)) return null;

  let skipped = 0;
  const pick = <T>(key: string, fits: (value: unknown) => value is T): T | null => {
    const value = oldSdkData[key];
    if (value === undefined || value === null) return null;
    if (fits(value)) return value;
    skipped += 1;
    return null;
  };
  const pickList = <T>(key: string, fits: (value: unknown) => value is T): T[] => {
    const value = oldSdkData[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      skipped += 1;
      return [];
    }
    const kept = value.filter(fits);
    skipped += value.length - kept.length;
    return kept;
  };

  const isString = (value: unknown): value is string => typeof value === "string" && value !== "";
  const isDisplay = (value: unknown): value is { surveyId: string; createdAt: string } =>
    isRecord(value) && isString(value.surveyId) && isIsoDate(value.createdAt);

  const userId = pick("userId", isString);
  const lastDisplayAt = pick("lastDisplayAt", isIsoDate);
  const user: TUserState = {
    expiresAt: userId ? new Date(0) : null,
    data: {
      ...DEFAULT_USER_STATE_NO_USER_ID.data,
      userId,
      contactId: pick("contactId", isString),
      segments: pickList("segments", isString),
      displays: pickList("displays", isDisplay).map(({ surveyId, createdAt }) => ({
        surveyId,
        createdAt: new Date(createdAt),
      })),
      responses: pickList("responses", isString),
      lastDisplayAt: lastDisplayAt ? new Date(lastDisplayAt) : null,
    },
  };

  if (skipped > 0) {
    Logger.getInstance().warn(
      `Skipped ${skipped.toString()} Old SDK data value(s) that didn't fit; the rest was carried over.`
    );
  }
  return user;
};

/**
 * The first setup rule (spec section 4 item 4): saved data with a user but no `workspaceId` holds Old SDK
 * data that no setup has tied to a workspace yet. The first setup keeps it for whatever `workspaceId` and
 * `appUrl` it names; from then on the saved data has a workspace, and a different one resets as usual.
 * Neither the old JS Core nor SDK Core ever saves a user without a `workspaceId` otherwise.
 */
export const getUntiedOldSdkUser = (saved: TConfig | undefined): TUserState | null => {
  // Saved data is unchecked JSON, so view it through a type that says any field may be missing.
  const loaded = saved as Partial<TConfig> | undefined;
  if (!loaded || loaded.workspaceId || !isRecord(loaded.user) || !isRecord(loaded.user.data)) return null;
  // Setup reads these lists; a user without them is unusable saved data, so the start is clean.
  const { segments, displays, responses } = loaded.user.data;
  if (![segments, displays, responses].every(Array.isArray)) return null;
  return loaded.user;
};
