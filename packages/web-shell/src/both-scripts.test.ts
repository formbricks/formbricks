// @vitest-environment node
import { beforeAll, describe, expect, test, vi } from "vitest";
import { JSDOM } from "jsdom";
import { buildOldJsCoreFile, buildWebShellFile } from "@/tests/build";
import {
  APP_URL,
  WORKSPACE_ID,
  codeAction,
  createFakeServer,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";

/*
 * The real files, on real (jsdom) pages: `/js/sdk/web.umd.cjs` as this package builds it, and the old JS
 * Core's `/js/formbricks.umd.cjs` from its sources. ADR 0072: both scripts share `formbricks-js` until 7.0,
 * and when both load on one page, the web shell wins when it can and two copies never run together.
 */

let webShellFile: string;
let oldJsCoreFile: string;

beforeAll(async () => {
  webShellFile = await buildWebShellFile();
  oldJsCoreFile = await buildOldJsCoreFile();
}, 60_000);

/** What a page's `formbricks` offers, typed loosely: either script may be behind it. */
interface TPageFormbricks {
  setup: (config: Record<string, unknown>) => Promise<void>;
  setUserId: (userId: string) => Promise<void>;
  track: (code: string) => Promise<void>;
}

type TRenderProps = {
  survey: { id: string };
  onDisplayCreated: () => void;
  onResponseCreated: (responseId?: string) => void;
};

// Every app survey has a segment; an identified user sees only the ones the server says they are in.
const SEGMENT = { id: "segment-all", hasFilters: false };
const SURVEYS = [
  makeSurvey("survey-a", codeAction("a"), { displayOption: "displayOnce", segment: SEGMENT }),
  makeSurvey("survey-b", codeAction("b"), { displayOption: "displayOnce", segment: SEGMENT }),
];
const USER = makeUserState({ userId: "user-1", contactId: "contact-1", segments: [SEGMENT.id] });

/**
 * One page load: a fresh window, the fake server behind `fetch`, a fake renderer, and the given storage.
 * `hasTargetingList` makes the server 6.3+ (ADR 0101).
 */
const loadPage = (saved: string | null = null, { hasTargetingList = false } = {}) => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://shop.example.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const page = dom.window;
  const server = createFakeServer({ workspace: makeWorkspaceState(SURVEYS), user: USER, hasTargetingList });
  const warn = vi.fn<typeof console.warn>();
  page.console.warn = warn;
  page.console.error = vi.fn<typeof console.error>();
  page.console.log = vi.fn<typeof console.log>();
  page.fetch = server.fetch as typeof fetch;
  if (saved !== null) page.localStorage.setItem("formbricks-js", saved);

  const renders: TRenderProps[] = [];
  page.formbricksSurveys = {
    renderSurvey: (props) => {
      renders.push(props as unknown as TRenderProps);
    },
  };

  return {
    page,
    server,
    warn,
    renders,
    run: (file: string): void => {
      page.eval(file);
    },
    formbricks: () => (page as unknown as { formbricks: TPageFormbricks }).formbricks,
    saved: () => page.localStorage.getItem("formbricks-js"),
    setup: () =>
      (page as unknown as { formbricks: TPageFormbricks }).formbricks.setup({
        workspaceId: WORKSPACE_ID,
        appUrl: APP_URL,
      }),
  };
};

const environmentRequests = (page: ReturnType<typeof loadPage>) =>
  page.server.requests.filter((request) => request.url.includes("/environment"));

describe("both scripts on one page", () => {
  test("web shell first: the old script's writes are ignored without a throw, and only the web shell runs", async () => {
    const page = loadPage();
    page.run(webShellFile);
    const webShell = page.formbricks();

    // The old file is strict-mode code that assigns `formbricks` twice (its own code and its UMD wrapper).
    expect(() => page.run(oldJsCoreFile)).not.toThrow();

    expect(page.formbricks()).toBe(webShell);
    expect(page.warn).toHaveBeenCalledTimes(1);
    expect(page.warn).toHaveBeenCalledWith(expect.stringContaining("tried to replace window.formbricks"));

    await page.setup();
    expect(environmentRequests(page)).toHaveLength(1);
    expect(page.saved()).not.toBeNull();
  });

  test("old JS Core first: the web shell warns and does nothing", async () => {
    const page = loadPage();
    page.run(oldJsCoreFile);
    const oldJsCore = page.formbricks();
    await page.setup();
    const savedByOldJsCore = page.saved();
    const requestCount = page.server.requests.length;

    expect(() => page.run(webShellFile)).not.toThrow();

    expect(page.formbricks()).toBe(oldJsCore);
    expect(page.warn).toHaveBeenCalledWith(expect.stringContaining("already runs on this page"));
    // No SDK Core started: nothing fetched, nothing saved, no second page listener.
    expect(page.server.requests).toHaveLength(requestCount);
    expect(page.saved()).toBe(savedByOldJsCore);
    expect(page.page.document.querySelectorAll("#formbricks-live-region")).toHaveLength(1);
  });
});

describe("formbricks-js goes both ways between the old JS Core and the web shell", () => {
  /** A field a newer script might add: each side keeps what it doesn't know. */
  const withFutureField = (saved: string | null, field: string): string =>
    JSON.stringify({ ...(JSON.parse(saved ?? "{}") as Record<string, unknown>), [field]: { kept: true } });

  const showAndDisplay = async (page: ReturnType<typeof loadPage>, code: string): Promise<void> => {
    const before = page.renders.length;
    await page.formbricks().track(code);
    await vi.waitFor(() => {
      expect(page.renders).toHaveLength(before + 1);
    });
    page.renders.at(-1)?.onDisplayCreated();
  };

  test("a user, displays and unknown fields survive old → web shell → old, and show-once holds", async () => {
    // Page 1, old JS Core: identifies the user and shows survey A once.
    const first = loadPage();
    first.run(oldJsCoreFile);
    await first.setup();
    await first.formbricks().setUserId("user-1");
    await vi.waitFor(() => {
      expect(first.saved()).toContain('"userId":"user-1"');
    });
    await showAndDisplay(first, "a");
    const userAfterFirst = (JSON.parse(first.saved() ?? "{}") as { user: { data: Record<string, unknown> } })
      .user;
    expect(userAfterFirst.data).toMatchObject({ userId: "user-1", contactId: "contact-1" });

    // Page 2, web shell: set up from the old JS Core's data without a request; A stays hidden, B shows.
    const second = loadPage(withFutureField(first.saved(), "fromNewerOldJsCore"));
    second.run(webShellFile);
    await second.setup();
    expect(second.server.requests).toEqual([]);
    await second.formbricks().track("a");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(second.renders).toEqual([]);
    await showAndDisplay(second, "b");
    const savedBySecond = JSON.parse(second.saved() ?? "{}") as {
      user: { data: { displays: { surveyId: string }[] } };
      fromNewerOldJsCore?: unknown;
    };
    expect(savedBySecond.fromNewerOldJsCore).toEqual({ kept: true });
    expect(savedBySecond.user.data).toMatchObject({ userId: "user-1", contactId: "contact-1" });
    expect(savedBySecond.user.data.displays.map((display) => display.surveyId)).toEqual([
      "survey-a",
      "survey-b",
    ]);

    // Page 3, old JS Core again: neither survey shows, and nothing was lost. It refetches the workspace,
    // which the web shell saves as expired (the next describe).
    const third = loadPage(withFutureField(second.saved(), "fromNewerWebShell"));
    third.run(oldJsCoreFile);
    await third.setup();
    await third.formbricks().track("a");
    await third.formbricks().track("b");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(third.renders).toEqual([]);
    expect(environmentRequests(third)).toHaveLength(1);
    expect(third.server.requests).toHaveLength(1);

    // A save on this page (logout clears only the user) keeps both unknown fields.
    await (third.formbricks() as unknown as { logout: () => Promise<void> }).logout();
    await vi.waitFor(() => {
      expect(third.saved()).toContain('"userId":null');
    });
    const savedByThird = JSON.parse(third.saved() ?? "{}") as Record<string, unknown>;
    expect(savedByThird.fromNewerOldJsCore).toEqual({ kept: true });
    expect(savedByThird.fromNewerWebShell).toEqual({ kept: true });
  }, 30_000);
});

/*
 * The web shell saves the workspace as SDK Core got it, without the Old SDK rule's filter. The old JS Core
 * reuses a saved workspace that hasn't expired and fails on a value it doesn't know, so the web shell
 * saves `workspace.expiresAt` as long past and keeps the real expiry where only it looks (ADR 0072).
 */
describe("a workspace the web shell saved is never reused by the old JS Core", () => {
  type TSavedWorkspace = { workspace: { expiresAt: string; data: { surveys: { id: string }[] } } };
  const savedWorkspace = (saved: string | null) => (JSON.parse(saved ?? "{}") as TSavedWorkspace).workspace;

  test("web shell saves, then the old JS Core refetches the workspace instead of reusing it", async () => {
    const first = loadPage();
    first.run(webShellFile);
    await first.setup();
    expect(new Date(savedWorkspace(first.saved()).expiresAt).getTime()).toBeLessThan(Date.now());

    const second = loadPage(first.saved());
    second.run(oldJsCoreFile);
    await second.setup();

    expect(environmentRequests(second)).toHaveLength(1);
    // The old JS Core's refetch is from an Old SDK: no `?sdk=`, so the server applies the Old SDK rule.
    expect(environmentRequests(second)[0].url).not.toContain("sdk=");
    expect(new Date(savedWorkspace(second.saved()).expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("web shell saves, then the web shell loads its real expiry and fetches nothing", async () => {
    const first = loadPage();
    first.run(webShellFile);
    await first.setup();

    const second = loadPage(first.saved());
    second.run(webShellFile);
    await second.setup();

    expect(second.server.requests).toEqual([]);
  });

  test("old JS Core saves after its refetch, then the web shell takes the old JS Core's expiry", async () => {
    const first = loadPage();
    first.run(webShellFile);
    await first.setup();
    const second = loadPage(first.saved());
    second.run(oldJsCoreFile);
    await second.setup();
    const oldJsCoreExpiry = savedWorkspace(second.saved()).expiresAt;

    const third = loadPage(second.saved());
    third.run(webShellFile);
    await third.setup();

    // The old JS Core's expiry is in the future, so the web shell reuses its workspace.
    expect(third.server.requests).toEqual([]);
    await third.formbricks().track("a");
    await vi.waitFor(() => {
      expect(third.renders.map((render) => render.survey.id)).toEqual(["survey-a"]);
    });
    expect(new Date(oldJsCoreExpiry).getTime()).toBeGreaterThan(Date.now());
  });
});

/*
 * ENG-7906: on a 6.3+ server the web shell saves the Targeting list under `targeting`, and beside it an
 * expired `workspace` with no surveys, so the old JS Core refetches and keeps the user.
 */
describe("the old JS Core after the web shell saved a Targeting list", () => {
  type TSaved = {
    workspace: { expiresAt: string; data: { surveys: unknown[] } };
    targeting?: { data: { surveys: Record<string, unknown>[] } };
    user: { data: { userId: string | null; displays: { surveyId: string }[]; responses: string[] } };
  };
  const parse = (saved: string | null) => JSON.parse(saved ?? "{}") as TSaved;
  const surveyRequests = (page: ReturnType<typeof loadPage>) =>
    page.server.requests.filter((request) => request.url.includes("/surveys/"));

  test("the old JS Core refetches, shows a survey and keeps the history; a show-once survey stays hidden on the web shell", async () => {
    // Page 1, web shell on a 6.3+ server: identifies the user, shows survey A, which gets a display and a response.
    const first = loadPage(null, { hasTargetingList: true });
    first.run(webShellFile);
    await first.setup();
    await first.formbricks().setUserId("user-1");
    await vi.waitFor(() => {
      expect(first.saved()).toContain('"userId":"user-1"');
    });
    await first.formbricks().track("a");
    await vi.waitFor(() => {
      expect(first.renders.map((render) => render.survey.id)).toEqual(["survey-a"]);
    });
    first.renders[0].onDisplayCreated();
    first.renders[0].onResponseCreated("response-1");
    await vi.waitFor(() => {
      expect(parse(first.saved()).user.data.responses).toEqual(["survey-a"]);
    });
    expect(environmentRequests(first)).toEqual([]);
    const savedByFirst = parse(first.saved());
    expect(savedByFirst.targeting?.data.surveys.map((survey) => survey.id)).toEqual(["survey-a", "survey-b"]);
    expect(savedByFirst.targeting?.data.surveys[0]).not.toHaveProperty("questions");
    expect(savedByFirst.workspace.data.surveys).toEqual([]);
    expect(new Date(savedByFirst.workspace.expiresAt).getTime()).toBeLessThan(Date.now());

    // Page 2, old JS Core: refetches the environment, keeps A hidden (answered), shows B once.
    const second = loadPage(first.saved(), { hasTargetingList: true });
    second.run(oldJsCoreFile);
    await second.setup();
    expect(environmentRequests(second)).toHaveLength(1);
    await second.formbricks().track("a");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(second.renders).toEqual([]);
    await second.formbricks().track("b");
    await vi.waitFor(() => {
      expect(second.renders.map((render) => render.survey.id)).toEqual(["survey-b"]);
    });
    second.renders[0].onDisplayCreated();
    await vi.waitFor(() => {
      expect(parse(second.saved()).user.data.displays).toHaveLength(2);
    });
    const savedBySecond = parse(second.saved());
    expect(savedBySecond.user.data).toMatchObject({ userId: "user-1", responses: ["survey-a"] });
    expect(savedBySecond.user.data.displays.map((display) => display.surveyId)).toEqual([
      "survey-a",
      "survey-b",
    ]);
    expect(savedBySecond.targeting).toEqual(savedByFirst.targeting);

    // Page 3, web shell: reads its Targeting list, fetches nothing at setup, and neither survey shows.
    const third = loadPage(second.saved(), { hasTargetingList: true });
    third.run(webShellFile);
    await third.setup();
    expect(third.server.requests).toEqual([]);
    await third.formbricks().track("b");
    await third.formbricks().track("a");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(third.renders).toEqual([]);
    expect(surveyRequests(third)).toEqual([]);
  }, 30_000);
});
