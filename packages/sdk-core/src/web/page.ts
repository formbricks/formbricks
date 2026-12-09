import type {
  TDeviceInfo,
  TShowConditionBrowser,
  TShowConditionDeviceType,
} from "@formbricks/types/show-conditions";
import { sendWebMessage } from "@/web/host";
import type { TPageFacts, TWebDevice, TWebStorageArea } from "@/web/messages";

/**
 * The page facts the web shell reads for SDK Core (URL, referrer, window width, `navigator`), and the web
 * build's own browser storage, mirrored from what the shell read at start and written back through it.
 * The old JS Core read `window`, `navigator` and `sessionStorage` itself; SDK Core never does.
 */

let page: TPageFacts = { url: "", path: "/", search: "", referrer: "", screenWidth: 0 };
let device: { deviceType: TShowConditionDeviceType; browser: TShowConditionBrowser } | null = null;

/** Storage key → value. A key that isn't here could not be read: its storage is blocked. */
const stored = new Map<string, string | null>();

export const setPageFacts = (facts: TPageFacts): void => {
  page = facts;
};

export const getPageFacts = (): TPageFacts => page;

const TABLET_UA = /iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobi)/i;
const PHONE_UA = /Mobi|iPhone|iPod|Windows Phone|Android/i;

export const getDeviceType = ({
  userAgent,
  maxTouchPoints,
  userAgentData,
}: TWebDevice): TShowConditionDeviceType => {
  if (userAgentData?.mobile) return "phone";
  // Chrome on an Android tablet reports `mobile: false`, which does not mean desktop.
  if (userAgentData?.platform === "Android") return "tablet";
  // iPadOS asks for desktop sites, so its user agent says "Macintosh"; only the touch screen gives it away.
  if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) return "tablet";
  if (TABLET_UA.test(userAgent)) return "tablet";
  if (PHONE_UA.test(userAgent)) return "phone";
  return "desktop";
};

// Order matters: Edge, Opera and Samsung Internet also say "Chrome", and Chrome also says "Safari".
const BROWSER_PATTERNS: [TShowConditionBrowser, RegExp][] = [
  ["edge", /Edg(e|A|iOS)?\//],
  ["opera", /OPR\/|OPiOS\//],
  ["samsung", /SamsungBrowser\//],
  ["firefox", /Firefox\/|FxiOS\//],
  ["chrome", /Chrome\/|CriOS\//],
  ["safari", /Safari\//],
];

export const getBrowser = (userAgent: string): TShowConditionBrowser =>
  BROWSER_PATTERNS.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? "other";

/** Device type and browser cannot change during a page, so they are worked out once, at start. */
export const setDevice = (navigatorInfo: TWebDevice): void => {
  device = { deviceType: getDeviceType(navigatorInfo), browser: getBrowser(navigatorInfo.userAgent) };
};

/** The window width can change (a phone rotates), so it comes from the latest page facts. */
export const getDeviceInfo = (): TDeviceInfo => ({
  ...(device ?? { deviceType: "desktop", browser: "other" }),
  screenWidth: page.screenWidth,
});

export const setStoredValues = (values: Partial<Record<string, string | null>>): void => {
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) stored.set(key, value);
  }
};

/** Takes a value the shell just read again, or forgets the key when it could not read it. */
export const refreshStoredValue = (key: string, value: string | null | undefined): void => {
  if (value === undefined) stored.delete(key);
  else stored.set(key, value);
};

/** `undefined` when the key's storage is blocked; `null` when it works but holds nothing. */
export const readStored = (key: string): string | null | undefined => stored.get(key);

/** Kept here at once, and written by the shell; a write it can't make leaves only this page's copy. */
export const writeStored = (area: TWebStorageArea, key: string, value: string): void => {
  if (!stored.has(key)) return;
  stored.set(key, value);
  sendWebMessage({ type: "web.storage.save", area, key, value });
};
