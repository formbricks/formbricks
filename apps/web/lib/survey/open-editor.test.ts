import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getCspRoute } from "@/lib/csp/content-security-policy";

const target = { workspaceId: "w1", surveyId: "s1" };

const setup = async (basePath = "") => {
  vi.doMock("@/lib/env-client", () => ({ NEXT_BASE_PATH: basePath }));
  const listeners: ((event: { persisted: boolean }) => void)[] = [];
  const location = { assign: vi.fn(), reload: vi.fn() };
  vi.stubGlobal("window", {
    location,
    addEventListener: (_: string, listener: (typeof listeners)[number]) => listeners.push(listener),
  });
  return { ...(await import("./open-editor")), location, listeners };
};

describe("survey editor navigation", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.doUnmock("@/lib/env-client");
    vi.unstubAllGlobals();
  });

  test("points at a page that gets the editor's policy", async () => {
    const { getSurveyEditorUrl } = await setup();
    const { pathname, search } = new URL(getSurveyEditorUrl({ ...target, mode: "cx" }), "https://x.example");
    expect(getCspRoute(pathname).profile).toBe("editor");
    expect(search).toBe("?mode=cx");
  });

  test("loads the editor as a new page, under the base path the browser needs", async () => {
    const { openSurveyEditor, location } = await setup("/fb");
    openSurveyEditor(target);
    expect(location.assign).toHaveBeenCalledExactlyOnceWith("/fb/workspaces/w1/surveys/s1/edit");
  });

  test("reloads the page it left when the browser restores it from memory", async () => {
    const { openSurveyEditor, location, listeners } = await setup();
    openSurveyEditor(target);
    listeners.forEach((listener) => listener({ persisted: false }));
    expect(location.reload).not.toHaveBeenCalled();
    listeners.forEach((listener) => listener({ persisted: true }));
    expect(location.reload).toHaveBeenCalledOnce();
  });
});
