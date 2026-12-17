import { describe, expect, test } from "vitest";
import { forgetDismissed, isDismissed, rememberDismissed } from "@/web/dismissed-creatives";
import { WEB_STORAGE_KEYS } from "@/web/messages";
import { refreshStoredValue, setStoredValues } from "@/web/page";

const { key: DISMISSED_KEY } = WEB_STORAGE_KEYS.dismissedCreatives;

// The SDK takes its creatives off the page when a setup refresh fails, and reads the closed ones again
// once it recovers (`forgetDismissed`).
describe("creatives closed for the visit", () => {
  test("with storage blocked, stay closed after the SDK takes its creatives off the page", () => {
    rememberDismissed("popup-button");

    forgetDismissed();

    expect(isDismissed("popup-button")).toBe(true);
  });

  test("with storage readable, are read from it again", () => {
    setStoredValues({ [DISMISSED_KEY]: null });
    rememberDismissed("banner-1");
    // Another page of the visit closed a different one meanwhile.
    refreshStoredValue(DISMISSED_KEY, '["banner-2"]');

    forgetDismissed();

    expect(isDismissed("banner-1")).toBe(false);
    expect(isDismissed("banner-2")).toBe(true);
  });
});
