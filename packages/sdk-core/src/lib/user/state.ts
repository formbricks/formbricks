import { startRepeatingTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { isNowExpired } from "@/lib/common/utils";
import { UpdateQueue } from "@/lib/user/update-queue";
import type { TUserState } from "@/types/config";

/** After a failed sync, the state is kept this long before the check tries again. */
const USER_STATE_RETRY_MS = 30 * 60_000;

let stopUserExpiryCheck: (() => void) | null = null;

export const DEFAULT_USER_STATE_NO_USER_ID: TUserState = {
  expiresAt: null,
  data: {
    userId: null,
    contactId: null,
    segments: [],
    displays: [],
    responses: [],
    lastDisplayAt: null,
  },
} as const;

/**
 * The 60 s user check (ENG-7620 #9). When an identified user's state has expired, it syncs `/user`
 * through the update queue (ENG-7620 #13); the 30-minute expiry comes from the server's answer. If the
 * sync fails after its retries, the state is kept and its expiry moves 30 minutes ahead. The old JS Core
 * pushed the expiry ahead every minute and never synced: the one deliberate web change. Chained
 * timeouts, not `setInterval` (not in the runtime baseline).
 */
export const addUserStateExpiryCheckListener = (): void => {
  const config = Config.getInstance();
  const updateInterval = 1000 * 60; // every 60 seconds

  if (stopUserExpiryCheck !== null) return;

  const intervalHandler = async (): Promise<void> => {
    const { userId } = config.get().user.data;
    const { expiresAt } = config.get().user;
    if (!userId || expiresAt === null || !isNowExpired(new Date(expiresAt))) return;

    Logger.getInstance().debug("User state expired. Syncing.");
    const updateQueue = UpdateQueue.getInstance();
    updateQueue.updateUserId(userId);
    if (await updateQueue.processUpdates({ now: true })) return;

    Logger.getInstance().debug("Keeping the user state and trying again in 30 minutes.");
    config.update({
      ...config.get(),
      user: { ...config.get().user, expiresAt: new Date(Date.now() + USER_STATE_RETRY_MS) },
    });
  };

  stopUserExpiryCheck = startRepeatingTimer(intervalHandler, updateInterval);
};

export const clearUserStateExpiryCheckListener = (): void => {
  if (stopUserExpiryCheck) {
    stopUserExpiryCheck();
    stopUserExpiryCheck = null;
  }
};
