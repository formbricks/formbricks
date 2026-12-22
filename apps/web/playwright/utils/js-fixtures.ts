import { type Page } from "@playwright/test";

export const trackAction = (key: string) => {
  const sdk = (window as unknown as { formbricks?: { track: (actionKey: string) => Promise<unknown> } })
    .formbricks;
  if (!sdk) throw new Error("Formbricks SDK is not loaded");
  return sdk.track(key);
};

/** Loads the host page and fires the seeded survey's code action once the SDK is there. */
export const showSurveyOnHostPage = async (page: Page, hostUrl: string, actionKey: string) => {
  await page.goto(hostUrl);
  await page.waitForFunction(
    () => Boolean((window as unknown as { formbricks?: unknown }).formbricks),
    null,
    {
      timeout: 120000,
    }
  );
  await page.evaluate(trackAction, actionKey);
};
