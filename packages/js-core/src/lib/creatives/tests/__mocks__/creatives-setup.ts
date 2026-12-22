import { afterEach, beforeAll, vi } from "vitest";
import { DEFAULT_CREATIVE_STYLE, type TCreativePayload } from "@formbricks/creatives";
import { setAppearance } from "@/lib/common/appearance";
import { Config } from "@/lib/common/config";
import { setIsSetup } from "@/lib/common/status";
import { removeCreatives } from "@/lib/creatives/creatives";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import type { TConfig, TWorkspaceStateSurvey } from "@/types/config";

vi.mock("@/lib/survey/widget", () => ({
  getOpenSurveyIds: vi.fn(() => []),
  openSurveyForCreative: vi.fn(() => Promise.resolve(true)),
  loadFormbricksSurveysExternally: vi.fn(() => Promise.resolve({})),
}));

export const NOW = Date.parse("2026-10-20T01:59:00.000Z");

export const feedbackButton = (overrides: Partial<TCreativePayload> = {}): TCreativePayload =>
  ({
    id: "creative-1",
    type: "feedbackButton",
    defaultLanguage: "en-US",
    style: DEFAULT_CREATIVE_STYLE,
    content: { label: { "en-US": "Feedback" }, icon: null },
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    destination: { type: "survey", surveyId: mockSurvey.id, opensAs: "popup" },
    showOn: "pageView",
    triggers: [],
    conditions: null,
    displayPercentage: null,
    startAt: null,
    endAt: null,
    ...overrides,
  }) as TCreativePayload;

export const shownButtons = (): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll("[data-formbricks-creative]")).flatMap((host) =>
    Array.from(host.shadowRoot?.querySelectorAll("button") ?? [])
  );

export const browserStorage = new Map<string, string>();
export const tabStorage = new Map<string, string>();

beforeAll(() => {
  // vitest.setup.ts swaps window, document and localStorage for hand-rolled mocks; this suite draws
  // into a real (jsdom) DOM.
  vi.unstubAllGlobals();
});

export const sendEvents = vi.fn((_url: string, _init: RequestInit) =>
  Promise.resolve(new Response(null, { status: 204 }))
);

/** The events requests sent so far, with their bodies parsed. */
export const sentEvents = () =>
  sendEvents.mock.calls.map(([url, init]) => ({
    url,
    init,
    body: JSON.parse(init.body as string) as unknown,
  }));

/** What the stubbed `Config` hands out; a test changes it in place. */
export let state: {
  creatives: TCreativePayload[];
  surveys: TWorkspaceStateSurvey[];
  clockOffset?: number;
  language?: string;
};

export const setUpCreativesTest = () => {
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
};

afterEach(() => {
  setAppearance("light");
  removeCreatives();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
