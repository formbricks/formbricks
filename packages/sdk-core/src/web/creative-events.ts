import {
  MAX_CREATIVE_EVENTS_PER_REQUEST,
  type TCreativeEvent,
  type TCreativeEventsBody,
  getCountedPage,
} from "@formbricks/creatives";
import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { sendWebMessage } from "@/web/host";
import { getDeviceInfo, getPageFacts } from "@/web/page";

/**
 * Counting creatives (ENG-4000), moved from the old JS Core's `lib/creatives/events.ts`: the Impressions
 * and Clicks of a page view travel together in one request (`TCreativeEventsBody`), sent 2 s after the
 * first of them or when the page is hidden. The web shell makes the request (with `keepalive`, so it
 * outlives the page); the server answers 204 whatever happens, so nothing waits for, reads or retries it.
 */

/** How long a page's first event waits for the rest before they are sent. */
const SEND_DELAY_MS = 2_000;

let batch: { page: string; events: TCreativeEvent[] } | null = null;
let sendTimer: TTimerId | null = null;

/** The page view the counted Impressions belong to, and the creatives counted on it. */
let impressionsPage: string | null = null;
const countedImpressions = new Set<string>();

/** Sends what is waiting. Also when the page is hidden (`page.hidden`, `visit` hide). */
export const sendCreativeEvents = (): void => {
  if (sendTimer !== null) cancelTimer(sendTimer);
  sendTimer = null;
  if (!batch) return;

  const { page, events } = batch;
  batch = null;
  const config = Config.getInstance().peek();
  if (!config) return;
  const body: TCreativeEventsBody = { page, deviceType: getDeviceInfo().deviceType, events };
  sendWebMessage({
    type: "creatives.events",
    url: `${config.appUrl}/api/v2/client/${config.workspaceId}/creatives/events`,
    body: JSON.stringify(body),
  });
};

const queueEvent = (event: TCreativeEvent, page: string): void => {
  // A batch is one page view's: a route change sends the last page's events first.
  if (batch && batch.page !== page) sendCreativeEvents();
  batch ??= { page, events: [] };
  batch.events.push(event);

  if (batch.events.length >= MAX_CREATIVE_EVENTS_PER_REQUEST) sendCreativeEvents();
  else sendTimer ??= startTimer(sendCreativeEvents, SEND_DELAY_MS);
};

/**
 * One Impression for each creative on the page that hasn't had one on this page view. A page view ends
 * when the page (host + path) changes, so a single-page-app route change starts a new one.
 */
export const countImpressions = (creativeIds: Iterable<string>): void => {
  const page = getCountedPage(getPageFacts().url);
  if (!page) return;
  if (page !== impressionsPage) {
    impressionsPage = page;
    countedImpressions.clear();
  }

  for (const creativeId of creativeIds) {
    if (countedImpressions.has(creativeId)) continue;
    countedImpressions.add(creativeId);
    queueEvent({ creativeId, type: "impression" }, page);
  }
};

/** A press that opened the creative's Destination. */
export const countClick = (creativeId: string): void => {
  const page = getCountedPage(getPageFacts().url);
  if (page) queueEvent({ creativeId, type: "click" }, page);
};

/** Sends what is waiting and forgets the page view, for when the SDK takes its creatives off the page. */
export const stopCountingCreatives = (): void => {
  sendCreativeEvents();
  impressionsPage = null;
  countedImpressions.clear();
};
