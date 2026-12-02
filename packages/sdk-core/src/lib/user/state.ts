import { startRepeatingTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import type { TUserState } from "@/types/config";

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
 * Every minute, pushes an identified user's state 30 minutes ahead. Chained timeouts, not `setInterval`
 * (not in the runtime baseline); the old JS Core also skipped the check outside a browser.
 */
export const addUserStateExpiryCheckListener = (): void => {
  const config = Config.getInstance();
  const updateInterval = 1000 * 60; // every 60 seconds

  if (stopUserExpiryCheck !== null) return;

  const intervalHandler = (): void => {
    const userId = config.get().user.data.userId;

    if (!userId) {
      return;
    }

    // extend the personState validity by 30 minutes:
    config.update({
      ...config.get(),
      user: {
        ...config.get().user,
        expiresAt: new Date(new Date().getTime() + 1000 * 60 * 30), // 30 minutes
      },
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
