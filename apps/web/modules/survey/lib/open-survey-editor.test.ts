/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { getCspRoute } from "@/lib/csp/content-security-policy";
import { holdPage } from "@/lib/page-navigation";
import { getSurveyEditorPath, useOpenSurveyEditor } from "./open-survey-editor";

const { push, openAsNewPage } = vi.hoisted(() => ({ push: vi.fn(), openAsNewPage: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/page-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/page-navigation")>()),
  openAsNewPage,
}));

const target = { workspaceId: "w1", surveyId: "s1" };
const EDITOR_PATH = "/workspaces/w1/surveys/s1/edit";

describe("survey editor navigation", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("points at a page that gets the editor's policy", () => {
    const { pathname, search } = new URL(getSurveyEditorPath({ ...target, mode: "cx" }), "https://x.example");
    expect(getCspRoute(pathname).profile).toBe("editor");
    expect(search).toBe("?mode=cx");
  });

  test("loads the editor as a new page", () => {
    renderHook(() => useOpenSurveyEditor()).result.current(target);
    expect(openAsNewPage).toHaveBeenCalledExactlyOnceWith(EDITOR_PATH);
    expect(push).not.toHaveBeenCalled();
  });

  test("stays in the page while a running export needs it", () => {
    const release = holdPage();
    renderHook(() => useOpenSurveyEditor()).result.current(target);
    release();
    expect(push).toHaveBeenCalledExactlyOnceWith(EDITOR_PATH);
    expect(openAsNewPage).not.toHaveBeenCalled();
  });

  // A path written by hand ends up in a `<Link>` or `router.push`, which keeps the old page's policy.
  test("no other source file spells the editor's path", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const offenders = ["app", "modules"].flatMap((folder) =>
      readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
        .map((file) => path.join(folder, file))
        .filter((file) => file !== path.join("modules", "survey", "lib", "open-survey-editor.ts"))
        .filter((file) => /\/surveys\/\$\{[^}]+\}\/edit\b/.test(readFileSync(path.join(root, file), "utf8")))
    );
    expect(offenders).toEqual([]);
  });
});
