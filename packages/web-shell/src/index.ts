/**
 * `/js/sdk/web.umd.cjs`: the web shell with SDK Core's web build inside. A site that swaps the old script
 * URL (`/js/formbricks.umd.cjs`) for this one keeps every `window.formbricks` method and its saved data.
 */
import { createSdkCore } from "@formbricks/sdk-core/web";
import { claimFormbricksGlobal } from "@/lib/global";
import { createWebShell } from "@/shell";

// The global is claimed explicitly, not left to the UMD wrapper: a leaked `exports` or `module` global on
// the page (another UMD bundle, a tag manager, an extension) would send the wrapper's value elsewhere.
export default claimFormbricksGlobal(globalThis as unknown as Record<string, unknown>, () =>
  createWebShell(createSdkCore)
);
