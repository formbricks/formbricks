import { type Mock, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import type * as Prefetch from "@/lib/survey/prefetch";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import { type TWorkspaceStateSurvey } from "@/types/config";

vi.mock("@/lib/common/config", () => ({
  Config: {
    getInstance: vi.fn(),
  },
}));

vi.mock("@/lib/common/logger", () => ({
  Logger: {
    getInstance: vi.fn(() => ({
      debug: vi.fn(),
      error: vi.fn(),
    })),
  },
}));

const RENDERER_HASH = "0123456789ab";
vi.stubGlobal("__FB_SURVEY_RENDERER_HASH__", RENDERER_HASH);

const APP_URL = "https://fake.app";
const BUNDLE_URL = `${APP_URL}/js/surveys.umd.cjs?v=${RENDERER_HASH}`;

const mockConfigWith = (filteredSurveys: TWorkspaceStateSurvey[]): void => {
  (Config.getInstance as Mock).mockReturnValue({
    get: vi.fn().mockReturnValue({ appUrl: APP_URL, filteredSurveys }),
  });
};

// The suite's document is the stub from vitest.setup.ts, so read what was appended to <head>.
const prefetchLinks = (): { rel: string; href: string }[] =>
  vi
    .mocked(document.head.appendChild)
    .mock.calls.map(([el]) => el as unknown as { rel: string; href: string })
    .filter((el) => el.rel === "prefetch");

// ENG-3776: the surveys bundle is prefetched only when a survey can show to this visitor.
describe("prefetchSurveysScriptIfEligible", () => {
  let prefetch: typeof Prefetch;

  beforeEach(async () => {
    Object.assign(window, { formbricksSurveys: undefined });
    // vitest.setup.ts resets modules before each test, so each test gets a fresh "already prefetched" flag.
    prefetch = await import("@/lib/survey/prefetch");
  });

  test("does not prefetch when no survey can show to the visitor", () => {
    mockConfigWith([]);
    prefetch.setSurveysScriptPrefetchAllowed(true);

    prefetch.prefetchSurveysScriptIfEligible();

    expect(prefetchLinks()).toHaveLength(0);
  });

  test("prefetches the renderer once when a survey can show", () => {
    mockConfigWith([mockSurvey]);
    prefetch.setSurveysScriptPrefetchAllowed(true);

    prefetch.prefetchSurveysScriptIfEligible();
    prefetch.prefetchSurveysScriptIfEligible();

    const links = prefetchLinks();
    expect(links).toHaveLength(1);
    // The same URL the script loads, so that load reuses this fetch from the HTTP cache.
    expect(links[0].href).toBe(BUNDLE_URL);
  });

  test("prefetches once a survey becomes eligible later, e.g. after identify", () => {
    prefetch.setSurveysScriptPrefetchAllowed(true);
    mockConfigWith([]);
    prefetch.prefetchSurveysScriptIfEligible();
    expect(prefetchLinks()).toHaveLength(0);

    mockConfigWith([mockSurvey]);
    prefetch.prefetchSurveysScriptIfEligible();

    expect(prefetchLinks()).toHaveLength(1);
  });

  test("does not prefetch when the host turned prefetch off", () => {
    mockConfigWith([mockSurvey]);
    prefetch.setSurveysScriptPrefetchAllowed(false);

    prefetch.prefetchSurveysScriptIfEligible();

    expect(prefetchLinks()).toHaveLength(0);
  });

  test("does not prefetch before setup has read the host's prefetch option", () => {
    mockConfigWith([mockSurvey]);

    prefetch.prefetchSurveysScriptIfEligible();

    expect(prefetchLinks()).toHaveLength(0);
    expect(Config.getInstance).not.toHaveBeenCalled();
  });
});

describe("prefetchSurveysScript", () => {
  test("prefetches when the renderer is incomplete and deduplicates subsequent calls", async () => {
    const { prefetchSurveysScript } = await import("@/lib/survey/prefetch");

    Object.assign(window, { formbricksSurveys: { renderSurvey: vi.fn() } });
    prefetchSurveysScript(APP_URL);
    expect(prefetchLinks()).toHaveLength(0);

    // The UMD wrapper publishes an empty global before the renderer is ready.
    Object.assign(window, { formbricksSurveys: {} });
    prefetchSurveysScript(APP_URL);
    prefetchSurveysScript(APP_URL);

    const links = prefetchLinks();
    expect(links).toHaveLength(1);
    expect(links[0]).not.toHaveProperty("as");
    expect(links[0].href).toBe(BUNDLE_URL);
  });
});
