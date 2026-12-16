import { describe, expect, test, vi } from "vitest";
import { launchSmokeBrowser } from "../launch-smoke-browser.mjs";

const crash = new Error(
  "browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n<launched> pid=5309"
);

describe("launchSmokeBrowser", () => {
  test("launches again after the browser crashes on startup, and says so", async () => {
    const browser = { close: vi.fn() };
    const launch = vi.fn().mockRejectedValueOnce(crash).mockResolvedValueOnce(browser);
    const warn = vi.fn();

    await expect(launchSmokeBrowser(launch, { warn })).resolves.toBe(browser);

    expect(launch).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "::warning::Browser failed to launch (attempt 1 of 3), retrying: browserType.launch: Target page, context or browser has been closed"
    );
  });

  test("fails with the browser's own error when every launch crashes", async () => {
    const launch = vi.fn().mockRejectedValue(crash);
    const warn = vi.fn();

    await expect(launchSmokeBrowser(launch, { warn })).rejects.toBe(crash);

    expect(launch).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test("launches once and stays silent when the browser starts", async () => {
    const browser = { close: vi.fn() };
    const launch = vi.fn().mockResolvedValue(browser);
    const warn = vi.fn();

    await expect(launchSmokeBrowser(launch, { warn })).resolves.toBe(browser);

    expect(launch).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });
});
