import { afterEach, beforeAll, vi } from "vitest";
import { DEFAULT_CREATIVE_STYLE, type TCreativePayload } from "@formbricks/creatives";
import { setAppearance } from "@/lib/common/appearance";
import { removeCreatives } from "@/lib/creatives/creatives";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";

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

afterEach(() => {
  setAppearance("light");
  removeCreatives();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
