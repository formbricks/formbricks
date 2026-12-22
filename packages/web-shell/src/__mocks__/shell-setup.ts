import { afterEach, beforeEach, vi } from "vitest";
import { codeAction, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { resetPage } from "@/tests/page";

/*
 * The web shell's side of the journey: setup, identify, track, a survey shows, storage, and the renderer
 * with its nonce, prefetch and live region. Each test drives `window.formbricks` on a fresh page with the
 * real SDK Core web build inside.
 */

export const CHECKOUT: ReturnType<typeof codeAction> = codeAction("checkout");
export const workspaceWith = (
  ...surveys: ReturnType<typeof makeSurvey>[]
): ReturnType<typeof makeWorkspaceState> =>
  makeWorkspaceState(surveys.length > 0 ? surveys : [makeSurvey("survey-1", CHECKOUT)]);

beforeEach(() => {
  resetPage();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});
