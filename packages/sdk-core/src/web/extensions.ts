import { getClockOffset } from "@formbricks/creatives";
import type { TWebExtensions } from "@/lib/common/extensions";

/**
 * The web build's rules, at the hooks shared code calls. The rest (show conditions, visit rules, no-code
 * actions, creatives) moves here with the web shell.
 */
export const webExtensions: TWebExtensions = {
  // Worked out on arrival and kept with the state: creative schedules run on the server's clock.
  onWorkspaceFetched: (state) => ({ ...state, clockOffset: getClockOffset(state.serverTime, Date.now()) }),
};
