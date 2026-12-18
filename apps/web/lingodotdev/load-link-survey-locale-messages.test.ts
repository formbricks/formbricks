import { describe, expect, test } from "vitest";
import { loadLinkSurveyLocaleMessages } from "./load-link-survey-locale-messages";
import { loadLocaleMessages } from "./load-locale-messages";

describe("loadLinkSurveyLocaleMessages", () => {
  test("loads the link-survey keys of the requested locale and leaves the rest out", async () => {
    const messages = (await loadLinkSurveyLocaleMessages("de-DE")) as {
      common: Record<string, string>;
    };

    expect(messages.common.report_survey).toBe("Umfrage melden");
    expect(messages.common).not.toHaveProperty("language");
    // The point of the subset: a fraction of the full locale a dashboard page loads.
    const full = await loadLocaleMessages("de-DE");
    expect(JSON.stringify(messages).length).toBeLessThan(JSON.stringify(full).length / 10);
  });

  test("returns the same promise for the same locale, so switching back fetches nothing new", () => {
    expect(loadLinkSurveyLocaleMessages("fr-FR")).toBe(loadLinkSurveyLocaleMessages("fr-FR"));
  });

  test("retries a locale whose load failed", async () => {
    const failed = loadLinkSurveyLocaleMessages("xx-XX");
    await expect(failed).rejects.toThrow(/xx-XX/);

    expect(loadLinkSurveyLocaleMessages("xx-XX")).not.toBe(failed);
    await expect(loadLinkSurveyLocaleMessages("xx-XX")).rejects.toThrow(/xx-XX/);
  });
});
