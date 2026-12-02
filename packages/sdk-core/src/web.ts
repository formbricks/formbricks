/**
 * The web build of SDK Core (`dist/web.js`), which the web shell bundles. It is the mobile build plus the
 * web-only rules, plugged in through the extension hooks (`lib/common/extensions.ts`).
 */
import { registerExtensions } from "@/lib/common/extensions";
import { webExtensions } from "@/web/extensions";

registerExtensions(webExtensions);

export { createSdkCore } from "@/core";
export { PROTOCOL } from "@/bridge/types";
export type * from "@/bridge/types";
