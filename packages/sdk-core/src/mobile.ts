/**
 * The mobile build of SDK Core (`dist/mobile.umd.cjs`, global `formbricksSdkCore`). It holds no show
 * conditions, no-code actions, visit rules or creatives, and assumes only the runtime baseline. It adds
 * the commands only mobile shells send, so the web build carries none of them.
 */
import { cleanup } from "@/bridge/cleanup";
import { addMobileCommand } from "@/bridge/commands";

addMobileCommand("cleanup", cleanup);

export { createSdkCore } from "@/core";
export { PROTOCOL } from "@/bridge/types";
export type { THost, TSdkCore } from "@/bridge/types";
