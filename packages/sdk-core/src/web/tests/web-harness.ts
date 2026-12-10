import type { TStartMessage } from "@/bridge/types";
import { APP_URL, type TUserStateJson, type TWorkspaceStateJson, WORKSPACE_ID } from "@/tests/fixtures";
import { type THarness, createHarness } from "@/tests/harness";
import type { TPageFacts, TWebDevice, TWebToShell } from "@/web/messages";

/** A fake web shell's page: what it sends in `web.start` and `page.facts`. */

export const PAGE: TPageFacts = {
  url: "https://shop.example.com/checkout/cart",
  path: "/checkout/cart",
  search: "",
  referrer: "https://www.google.com/",
  screenWidth: 1280,
};

export const DESKTOP: TWebDevice = {
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  maxTouchPoints: 0,
};

/** Every web storage key readable and empty: a fresh tab. */
export const FRESH_STORAGE = {
  "formbricks-visit": null,
  "formbricks-dismissed-creatives": null,
  "formbricks-creative-share": null,
};

export const pageAt = (path: string, search = ""): TPageFacts => ({
  ...PAGE,
  url: `https://shop.example.com${path}${search}`,
  path,
  search,
});

/** The web-only messages SDK Core sent, of one type. */
export const webMessages = <T extends TWebToShell["type"]>(
  harness: THarness,
  type: T
): Extract<TWebToShell, { type: T }>[] =>
  (harness.sent as unknown as TWebToShell[]).filter(
    (message): message is Extract<TWebToShell, { type: T }> => message.type === type
  );

/** The value SDK Core last saved under a web storage key, or `undefined`. */
export const lastStored = (harness: THarness, key: string): string | undefined =>
  webMessages(harness, "web.storage.save")
    .filter((message) => message.key === key)
    .at(-1)?.value;

/** A web build, started like the web shell starts it, then set up. */
export const setUpWeb = async ({
  workspace,
  user,
  page = PAGE,
  device = DESKTOP,
  stored = FRESH_STORAGE,
  start = {},
}: {
  workspace: TWorkspaceStateJson;
  user?: TUserStateJson;
  page?: TPageFacts;
  device?: TWebDevice;
  stored?: Partial<Record<string, string | null>>;
  start?: Partial<TStartMessage>;
}): Promise<THarness> => {
  const harness = await createHarness({ build: "web" });
  harness.serve({ workspace, user });
  harness.start({ platform: "web-shell", ...start });
  harness.receive({ type: "web.start", device, page, stored });
  const result = await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
  if (!("ok" in result)) throw new Error(`setup failed: ${JSON.stringify(result)}`);
  return harness;
};
