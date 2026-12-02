/**
 * The mobile build of SDK Core (`dist/mobile.umd.cjs`, global `formbricksSdkCore`). It holds no show
 * conditions, no-code actions, visit rules or creatives, and assumes only the runtime baseline.
 */
export { createSdkCore } from "@/core";
export { PROTOCOL } from "@/bridge/types";
export type { THost, TSdkCore } from "@/bridge/types";
