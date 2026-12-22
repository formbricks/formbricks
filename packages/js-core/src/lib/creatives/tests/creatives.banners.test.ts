// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { type TBannerPayload, type TCreativePayload } from "@formbricks/creatives";
import { Config } from "@/lib/common/config";
import { setIsSetup } from "@/lib/common/status";
import { reconcileCreatives, removeCreatives } from "@/lib/creatives/creatives";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import { getOpenSurveyIds, openSurveyForCreative } from "@/lib/survey/widget";
import type * as Widget from "@/lib/survey/widget";
import type { TConfig, TWorkspaceStateSurvey } from "@/types/config";
import {
  NOW,
  browserStorage,
  feedbackButton,
  sendEvents,
  sentEvents,
  tabStorage,
} from "./__mocks__/creatives-setup";

vi.mock("@/lib/survey/widget", () => ({
  getOpenSurveyIds: vi.fn(() => []),
  openSurveyForCreative: vi.fn(() => Promise.resolve(true)),
  loadFormbricksSurveysExternally: vi.fn(() => Promise.resolve({})),
}));

// Imported with this file, not inside a test: `vitest.setup.ts` resets the module registry before each
// test, and a later import would get a `Config` other than the one the tests stub.
const actualWidget = await vi.importActual<typeof Widget>("@/lib/survey/widget");

let state: {
  creatives: TCreativePayload[];
  surveys: TWorkspaceStateSurvey[];
  clockOffset?: number;
  language?: string;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  setIsSetup(true);
  window.history.replaceState({}, "", "/");
  sendEvents.mockClear();
  vi.stubGlobal("fetch", sendEvents);
  // Node's own `localStorage` global shadows jsdom's, so storage is a stand-in.
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => browserStorage.get(key) ?? null,
    setItem: (key: string, value: string) => browserStorage.set(key, value),
    clear: () => browserStorage.clear(),
  });
  tabStorage.clear();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => tabStorage.get(key) ?? null,
    setItem: (key: string, value: string) => tabStorage.set(key, value),
  });
  state = { creatives: [feedbackButton()], surveys: [mockSurvey] };
  vi.spyOn(Config, "getInstance").mockReturnValue({
    get: () =>
      ({
        appUrl: "https://app.formbricks.test",
        workspaceId: "clws1234567890123456789012",
        workspace: {
          expiresAt: new Date(NOW + 3_600_000),
          clockOffset: state.clockOffset,
          data: { surveys: state.surveys, actionClasses: [], creatives: state.creatives, settings: {} },
        },
        user: { data: { language: state.language } },
      }) as unknown as TConfig,
  } as unknown as Config);
});

describe("banners (ENG-3576)", () => {
  const banner = (
    id: string,
    {
      placement = "top",
      layout = "inPage",
      ...overrides
    }: Partial<TBannerPayload> & {
      placement?: "top" | "bottom";
      layout?: "inPage" | "overlay";
    } = {}
  ): TCreativePayload =>
    ({
      ...feedbackButton(),
      id,
      type: "banner",
      content: {
        message: { "en-US": [{ text: `Notice ${id}` }] },
        button: null,
        dismissible: true,
        accessibleName: null,
      },
      labels: { siteNotice: { "en-US": "Site notice" }, dismiss: { "en-US": "Dismiss" } },
      position: { desktop: { placement, layout }, phone: null },
      destination: null,
      ...overrides,
    }) as TCreativePayload;

  const bannerHosts = (): Element[] =>
    Array.from(document.querySelectorAll("[data-formbricks-creative]")).filter((host) =>
      host.shadowRoot?.querySelector(".fb-creative-banner")
    );

  const hostOf = (id: string): HTMLElement => {
    const host = document.querySelector<HTMLElement>(`[data-formbricks-creative="${id}"]`);
    if (!host) throw new Error(`${id} is not on the page`);
    return host;
  };

  const controlOf = (id: string, selector: string): HTMLElement => {
    const control = hostOf(id).shadowRoot?.querySelector<HTMLElement>(selector);
    if (!control) throw new Error(`${id} has no ${selector}`);
    return control;
  };

  beforeEach(() => {
    document.body.replaceChildren(document.createElement("main"));
  });

  test("puts In page banners at the top of the page, newest on top, whatever order they arrive in", () => {
    // The payload lists creatives newest first.
    state.creatives = [banner("newer"), banner("older")];
    reconcileCreatives();

    expect(document.body.firstElementChild).toBe(hostOf("newer"));
    expect(bannerHosts().map((host) => host.getAttribute("data-formbricks-creative"))).toEqual([
      "newer",
      "older",
    ]);

    state.creatives = [banner("newest"), banner("newer"), banner("middle"), banner("older")];
    reconcileCreatives();

    expect(bannerHosts().map((host) => host.getAttribute("data-formbricks-creative"))).toEqual([
      "newest",
      "newer",
      "middle",
      "older",
    ]);
    expect(bannerHosts()[3].nextElementSibling?.tagName).toBe("MAIN");
  });

  describe("Overlay banners", () => {
    /** Bars as tall as their message says (jsdom lays nothing out): `Notice <id>` is 40 px, … */
    let barHeights: Record<string, number>;

    beforeEach(() => {
      barHeights = {};
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement
      ) {
        const id = this.textContent.replace("Notice ", "");
        return {
          height: this.classList.contains("fb-creative-banner") ? (barHeights[id] ?? 40) : 0,
        } as DOMRect;
      });
    });

    const insetsOf = (id: string) => ({
      top: hostOf(id).style.getPropertyValue("--fb-creative-top"),
      bottom: hostOf(id).style.getPropertyValue("--fb-creative-bottom"),
    });

    test("stack below the newer ones on their edge, and feedback buttons keep clear of all of them", () => {
      barHeights = { "top-new": 40, "top-old": 64, bottom: 52 };
      state.creatives = [
        banner("top-new", { layout: "overlay" }),
        feedbackButton(),
        banner("bottom", { placement: "bottom", layout: "overlay" }),
        banner("in-page"),
        banner("top-old", { layout: "overlay" }),
      ];

      reconcileCreatives();

      expect(insetsOf("top-new").top).toBe("0px");
      expect(insetsOf("top-old").top).toBe("40px");
      expect(insetsOf("bottom").bottom).toBe("0px");
      expect(insetsOf("creative-1")).toEqual({ top: "104px", bottom: "52px" });
    });

    test("restack when a banner's size changes, on the edge the viewport puts it", () => {
      let onResize: (() => void) | undefined;
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            onResize = callback;
          }
          observe = vi.fn();
          disconnect = vi.fn();
        }
      );
      const phone = { matches: false };
      vi.stubGlobal(
        "matchMedia",
        vi.fn(() => phone)
      );
      state.creatives = [
        banner("first", {
          layout: "overlay",
          position: {
            desktop: { placement: "top", layout: "overlay" },
            phone: { placement: "bottom", layout: "overlay" },
          },
        }),
        feedbackButton(),
      ];
      reconcileCreatives();
      expect(insetsOf("creative-1")).toEqual({ top: "40px", bottom: "0px" });

      // The window narrows below 768 px: the bar wraps onto two lines and moves to the bottom.
      phone.matches = true;
      barHeights = { first: 80 };
      onResize?.();

      expect(insetsOf("first").bottom).toBe("0px");
      expect(insetsOf("creative-1")).toEqual({ top: "0px", bottom: "80px" });
    });

    test("push the In page banners below the top Overlays, so at the top of the page every banner shows", () => {
      let onResize: (() => void) | undefined;
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            onResize = callback;
          }
          observe = vi.fn();
          disconnect = vi.fn();
        }
      );
      barHeights = { "top-new": 40, "top-old": 29, bottom: 52 };
      state.creatives = [
        banner("in-page-new"),
        banner("top-new", { layout: "overlay" }),
        banner("bottom", { placement: "bottom", layout: "overlay" }),
        banner("in-page-old"),
        banner("top-old", { layout: "overlay" }),
      ];

      reconcileCreatives();

      // The first In page banner in the flow starts below both top Overlays; the next follows it.
      expect(insetsOf("in-page-new").top).toBe("69px");
      expect(insetsOf("in-page-old").top).toBe("0px");

      // A top Overlay wraps onto a second line: the In page banners move down with it.
      barHeights = { "top-new": 80, "top-old": 29 };
      onResize?.();
      expect(insetsOf("in-page-new").top).toBe("109px");

      // With no top Overlay left, the In page banner sits where it always did (a reserved slot holds it).
      state.creatives = [banner("in-page-new"), banner("bottom", { placement: "bottom", layout: "overlay" })];
      reconcileCreatives();
      expect(insetsOf("in-page-new").top).toBe("0px");
    });
  });

  describe("Dismiss", () => {
    const shownIds = (): (string | null)[] =>
      bannerHosts().map((host) => host.getAttribute("data-formbricks-creative"));

    test("closes the banner for the rest of the visit, across pages and page loads", () => {
      state.creatives = [banner("notice"), banner("other")];
      reconcileCreatives();

      controlOf("notice", "[aria-label=Dismiss]").click();
      expect(shownIds()).toEqual(["other"]);

      // A state refresh or a same-page URL change keeps it closed…
      window.history.replaceState({}, "", "/?tab=2#faq");
      reconcileCreatives();
      expect(shownIds()).toEqual(["other"]);

      // …so does the next page view, a single-page-app route change…
      window.history.pushState({}, "", "/pricing");
      reconcileCreatives();
      expect(shownIds()).toEqual(["other"]);

      // …and a multi-page site's next page load, where the SDK starts with fresh memory.
      removeCreatives();
      reconcileCreatives();
      expect(shownIds()).toEqual(["other"]);
    });

    test("starts over in a new tab, and lasts for this document when storage is blocked", () => {
      state.creatives = [banner("notice")];
      reconcileCreatives();
      controlOf("notice", "[aria-label=Dismiss]").click();

      // A new tab has its own, empty sessionStorage.
      removeCreatives();
      tabStorage.clear();
      reconcileCreatives();
      expect(shownIds()).toEqual(["notice"]);

      vi.stubGlobal("sessionStorage", {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      });
      removeCreatives();
      reconcileCreatives();
      controlOf("notice", "[aria-label=Dismiss]").click();
      window.history.pushState({}, "", "/pricing");
      reconcileCreatives();
      expect(shownIds()).toEqual([]);
    });

    test("is not a Click", async () => {
      state.creatives = [banner("notice")];
      reconcileCreatives();

      controlOf("notice", "[aria-label=Dismiss]").click();
      await vi.advanceTimersByTimeAsync(2_000);

      expect(sentEvents()[0].body).toMatchObject({ events: [{ creativeId: "notice", type: "impression" }] });
    });
  });

  const bannerWithButton = (dismissible: boolean) =>
    banner("notice", {
      content: {
        message: { "en-US": [{ text: "Open Enrollment ends Dec 15." }] },
        button: { label: { "en-US": "See plans" } },
        dismissible,
        accessibleName: null,
      },
      destination: { type: "link", url: "https://example.com/plans" },
    });

  test("its button opens the Destination, counts a Click, and closes a dismissible banner on that page", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    state.creatives = [bannerWithButton(true)];
    reconcileCreatives();

    controlOf("notice", ".fb-creative-banner-button").click();

    expect(open).toHaveBeenCalledWith("https://example.com/plans", "_blank", "noopener");
    expect(bannerHosts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sentEvents()[0].body).toMatchObject({
      events: [
        { creativeId: "notice", type: "impression" },
        { creativeId: "notice", type: "click" },
      ],
    });
  });

  test("its button leaves a banner that can't be dismissed in place, so a critical notice stays", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    state.creatives = [bannerWithButton(false)];
    reconcileCreatives();

    controlOf("notice", ".fb-creative-banner-button").click();
    reconcileCreatives();

    expect(open).toHaveBeenCalledTimes(1);
    expect(bannerHosts()).toHaveLength(1);
  });

  test("its button leaves the banner in place, and counts no Click, until its survey is on screen", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(getOpenSurveyIds).mockReturnValue([]);
    // The real opener, so the press goes all the way to loading the surveys renderer.
    vi.mocked(openSurveyForCreative).mockImplementationOnce(actualWidget.openSurveyForCreative);
    state.creatives = [
      banner("notice", {
        content: {
          message: { "en-US": [{ text: "Tell us how we did." }] },
          button: { label: { "en-US": "Take the survey" } },
          dismissible: true,
          accessibleName: null,
        },
        destination: { type: "survey", surveyId: mockSurvey.id, opensAs: "popup" },
      }),
    ];
    reconcileCreatives();

    controlOf("notice", ".fb-creative-banner-button").click();
    // The renderer fails to load: no survey opens.
    const renderer = document.head.querySelector('script[src*="/js/surveys.umd.cjs"]');
    expect(renderer).not.toBeNull();
    renderer?.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(bannerHosts()).toHaveLength(1);
    expect(tabStorage.has("formbricks-dismissed-creatives")).toBe(false);
    expect(sentEvents().map(({ body }) => body)).toEqual([
      expect.objectContaining({ events: [{ creativeId: "notice", type: "impression" }] }),
    ]);

    // Pressed again, the survey opens this time: now it is a Click, and the banner has done its job.
    controlOf("notice", ".fb-creative-banner-button").click();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(openSurveyForCreative).toHaveBeenCalledTimes(2);
    expect(bannerHosts()).toEqual([]);
    expect(sentEvents().map(({ body }) => body)).toEqual([
      expect.objectContaining({ events: [{ creativeId: "notice", type: "impression" }] }),
      expect.objectContaining({ events: [{ creativeId: "notice", type: "click" }] }),
    ]);
  });
});
