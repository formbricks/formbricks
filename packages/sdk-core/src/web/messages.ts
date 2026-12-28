import { CREATIVE_SHARE_STORAGE_KEY, type TDrawnCreativeView, type TPopupView } from "@formbricks/creatives";
import type { TSurveyProps } from "@/bridge/types";

/**
 * The messages only the web shell and SDK Core's web build exchange, next to the bridge contract. Both
 * ship in the same file (`/js/sdk/web.umd.cjs`), so these may change in any PR (ADR 0070); a mobile shell
 * never sends or gets them. The browser parts stay in the web shell and the rules about them here
 * (spec section 6).
 */

/** The parts of `navigator` the device rules read. */
export interface TWebDevice {
  userAgent: string;
  maxTouchPoints: number;
  /** Chromium only (User-Agent Client Hints); absent in Safari and Firefox. */
  userAgentData?: { mobile: boolean; platform: string };
}

/** What the page looks like now. The shell sends it before every command and on every page change. */
export interface TPageFacts {
  url: string;
  /** `location.pathname` and `location.search`, for the visit rules. */
  path: string;
  search: string;
  referrer: string;
  /** `window.innerWidth`: it changes when a phone rotates, so it is sent again. */
  screenWidth: number;
}

export type TWebStorageArea = "session" | "local";

/** A click on the page that matched these click actions' element selectors (the shell checks the DOM). */
export interface TClickAction {
  name: string;
  cssSelector?: string;
  innerHtml?: string;
}

export type TVisitEvent =
  /** `pushState` or `popstate`. */
  | "navigation"
  /** `replaceState`: corrects the current page's path. */
  | "replace"
  /** A page restored from the back/forward cache (`pageshow` with `persisted`). */
  | "restore"
  /** `pagehide`: the page's time is banked and the waiting creative events go out. */
  | "hide";

/** Shell → web build. Each is answered only if it is a command. */
export type TWebToCore =
  | {
      type: "web.start";
      device: TWebDevice;
      page: TPageFacts;
      /** The web build's own storage keys as the shell read them. A key that is missing could not be read. */
      stored: Partial<Record<string, string | null>>;
    }
  /**
   * The responses in progress this browser holds now (`inProgress.save`), survey ID → value. Sent before every
   * other message, so SDK Core never decides on an entry another tab has changed.
   */
  | { type: "inProgress.entries"; entries: Record<string, string> }
  | { type: "page.facts"; page: TPageFacts }
  /** `stored` is the visit key as read now, so a visit the site cleared starts over; missing when blocked. */
  | { type: "visit"; event: TVisitEvent; page: TPageFacts; stored?: string | null }
  /** The page is hidden (`visibilitychange`): the waiting creative events go out. */
  | { type: "page.hidden" }
  | { type: "creative.click"; id: string }
  | { type: "creative.dismiss"; id: string }
  /** The Pop-up `popup.show` asked for is on the page: its Impression counts. */
  | { type: "popup.shown"; id: string }
  /** The Pop-up's Button was pressed. */
  | { type: "popup.click"; id: string }
  /** The visitor closed the Pop-up (X, Esc, backdrop), or the shell could not show it. Never for `popup.close`. */
  | { type: "popup.closed"; id: string }
  /** The survey inside the Pop-up switched its language: a code of the survey's, or `"default"`. */
  | { type: "popup.language"; id: string; language: string }
  /** The renderer drew a survey that continues a response, which saves no display (ADR 0121). */
  | { type: "survey.continued"; id: string }
  /** The survey is closing, by the X or by itself. Sent at once; `survey.closed` follows when it is off the page. */
  | { type: "survey.closing"; id: string }
  /** The visitor restarts the survey (ADR 0122). Answered with `survey.restarted`. */
  | { type: "survey.restart"; id: string }
  /**
   * The server stored a save of this show's response (Finish later, ADR 0124): the one that created it may
   * bring the browser's key. Answered with `survey.keyKept`.
   */
  | {
      type: "survey.responseSaved";
      id: string;
      responseId: string;
      continueKey?: string;
      finished: boolean;
    };

/** Web build → shell. None needs an answer. */
export type TWebToShell =
  | { type: "web.storage.save"; area: TWebStorageArea; key: string; value: string }
  /**
   * A survey can show to this visitor: the shell warms the renderer cache, so visitors with none never
   * download it (ENG-3776). Sent on every config update that leaves one.
   */
  | { type: "surveys.eligible" }
  /** The click actions' element selectors, sent whenever the workspace state changes. */
  | { type: "noCode.clickActions"; actions: TClickAction[] }
  /** What the page shows, newest first; an empty list takes every creative off the page. */
  | { type: "creatives.show"; views: TDrawnCreativeView[] }
  /** One batch of creative Impressions and Clicks, sent with `keepalive` so it outlives the page. */
  | { type: "creatives.events"; url: string; body: string }
  /** A creative's Destination is a link: the shell opens it in a new tab. */
  | { type: "creative.openTab"; url: string }
  /** A Pop-up waits out its delay: the shell loads its images (and the survey renderer) meanwhile. */
  | { type: "popup.prepare"; view: TPopupView }
  /**
   * Shows a Pop-up (spec 7), with the survey it holds: `survey.id` is its show, answered with the same
   * `survey.displayCreated`, `survey.responseCreated` and `survey.finished` as a `survey.show`. Its end is
   * `popup.closed` (or SDK Core's `popup.close`), never `survey.closed`.
   */
  | { type: "popup.show"; view: TPopupView; survey: { id: string; props: TSurveyProps } | null }
  /** Takes the Pop-up off the page, survey included; nothing is answered. */
  | { type: "popup.close" }
  /** The open Pop-up's own texts in the language its survey switched to (`popup.language`). */
  | { type: "popup.update"; view: TPopupView }
  /** Answers `survey.responseSaved`: the key SDK Core keeps for the response now, `null` for none. */
  | { type: "survey.keyKept"; id: string; key: string | null }
  /**
   * Answers `survey.restart`. `isRestarted` is false when the response could not be ended. With
   * `hiddenFieldsRecord`, the survey starts over with this page's values instead of the ended response's.
   */
  | {
      type: "survey.restarted";
      id: string;
      isRestarted: boolean;
      hiddenFieldsRecord?: TSurveyProps["hiddenFieldsRecord"];
    }
  /**
   * Writes the survey's entry on the customer's site, in a session cookie or in localStorage, and removes it from
   * the other; `null` removes both.
   */
  | { type: "inProgress.save"; surveyId: string; value: string | null; isSession: boolean }
  /** Removes every entry: logout, a user switch. */
  | { type: "inProgress.clear" };

/** The web-only commands. They are queued and answered like the shared ones. */
export interface TWebCommandArgs {
  /** The page URL, after setup, on `registerRouteChange()` and on every SPA navigation. */
  checkPageUrl: { url: string };
  /** A click (with the click actions whose selectors matched), an exit intent or a 50 % scroll. */
  noCodeAction:
    | { kind: "click"; actionNames: string[] }
    | { kind: "exitIntent" }
    | { kind: "fiftyPercentScroll" };
  /** `setLanguage()` changed which language creatives show in. */
  redrawCreatives: Record<string, never>;
}

/** The storage keys the web build owns, read by the shell for `web.start`. */
export const WEB_STORAGE_KEYS = {
  visit: { area: "session", key: "formbricks-visit" },
  dismissedCreatives: { area: "session", key: "formbricks-dismissed-creatives" },
  creativeShare: { area: "local", key: CREATIVE_SHARE_STORAGE_KEY },
} as const satisfies Record<string, { area: TWebStorageArea; key: string }>;
