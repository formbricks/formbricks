import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TDebugEvent } from "@formbricks/sdk-core/web";

const PANEL_STYLE = "#formbricks-debug-panel";

// The panel mounts as soon as its script loads, so each case sets the page up first and imports after.
const loadPanel = async (): Promise<HTMLStyleElement | null | undefined> => {
  vi.resetModules();
  await import("@/debug-panel");
  return document.querySelector(PANEL_STYLE)?.shadowRoot?.querySelector("style");
};

describe("debug panel styles", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    delete window.__formbricksNonce;
  });

  // The host page's `style-src` has no 'unsafe-inline', so a <style> without the nonce the page gave
  // `setNonce()` is blocked and the panel renders unstyled, with a violation on the customer's page.
  test("carries the CSP nonce the host page registered", async () => {
    window.__formbricksNonce = "test-nonce-123";

    const style = await loadPanel();

    expect(style?.getAttribute("nonce")).toBe("test-nonce-123");
  });

  test("sets no nonce attribute when the host page registered none", async () => {
    const style = await loadPanel();

    expect(style).toBeTruthy();
    expect(style?.hasAttribute("nonce")).toBe(false);
  });
});

describe("what the panel shows", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    delete (window as { formbricks?: unknown }).formbricks;
  });

  const panelText = (): string =>
    document.querySelector(PANEL_STYLE)?.shadowRoot?.querySelector(".panel")?.textContent ?? "";

  test("subscribes to formbricks_debug and shows the visit and each survey's outcome", async () => {
    const on = vi.fn<(event: "formbricks_debug", handler: (event: TDebugEvent) => void) => void>(
      (_event, handler) => {
        handler({
          type: "visit",
          at: 0,
          visit: {
            pagesViewed: 2,
            uniquePagesViewed: 2,
            timeOnSite: 12,
            entryReferrer: "",
            visitedUrls: ["/", "/plans"],
            uniquePaths: ["/", "/plans"],
          },
          device: { deviceType: "desktop", browser: "chrome", screenWidth: 1280 },
        });
        handler({
          type: "survey",
          at: 0,
          surveyId: "survey-1",
          action: "checkout",
          stage: "trigger",
          outcome: "shown",
        });
        // Told again on the next decision: shown once.
        handler({ type: "popup", at: 0, popupId: "popup-1", outcome: "excluded", exclusion: "cooldown" });
        handler({ type: "popup", at: 0, popupId: "popup-1", outcome: "excluded", exclusion: "cooldown" });
      }
    );
    (window as { formbricks?: unknown }).formbricks = { on };

    await loadPanel();

    expect(on).toHaveBeenCalledWith("formbricks_debug", expect.any(Function));
    expect(panelText()).toContain("Pages viewed: 2 (2 unique)");
    expect(panelText()).toContain("Survey survey-1");
    expect(panelText()).toContain("Pop-up popup-1");
    expect(panelText().split("Not shown (its survey): inside the cooldown period")).toHaveLength(2);
  });

  test("says so when no Formbricks SDK is on the page", async () => {
    await loadPanel();

    expect(panelText()).toContain("The Formbricks SDK was not found on this page.");
  });
});
