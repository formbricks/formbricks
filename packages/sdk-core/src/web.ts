/**
 * The web build of SDK Core (`dist/web.js`), which the web shell bundles. It is the mobile build plus the
 * web-only rules, plugged in through the extension hooks (`lib/common/extensions.ts`), and the commands
 * only the web shell sends (`web/commands.ts`).
 */
import type { THost, TSdkCore } from "@/bridge/types";
import { createSdkCore as createSharedSdkCore } from "@/core";
import { registerExtensions } from "@/lib/common/extensions";
import { receiveWebCommand } from "@/web/commands";
import { webExtensions } from "@/web/extensions";

registerExtensions(webExtensions);

/** SDK Core with the web-only commands in front of the shared ones. */
export const createSdkCore = (host: THost): TSdkCore => {
  const core = createSharedSdkCore(host);
  return {
    receive: (json: string): void => {
      if (!receiveWebCommand(json)) core.receive(json);
    },
  };
};

export { PROTOCOL } from "@/bridge/types";
export type * from "@/bridge/types";
export type { TWebCommandName } from "@/web/commands";
export type { TFormbricksEventName, TFormbricksEventPayloads } from "@/lib/common/events";
export type { TDebugEvent } from "@/types/debug";
