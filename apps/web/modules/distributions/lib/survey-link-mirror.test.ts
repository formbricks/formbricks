import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { keepSurveyLinkSettings, withoutSurveyLinkSettings } from "./survey-link-mirror";

const STORED = {
  pin: "4321",
  isVerifyEmailEnabled: true,
  recaptcha: { enabled: true, threshold: 0.7 },
  metadata: { title: { default: "Tell us" } },
  slug: "tell-us",
  singleUse: { enabled: true, isEncrypted: true },
};
const STALE = {
  pin: null,
  isVerifyEmailEnabled: false,
  recaptcha: { enabled: false, threshold: 0.1 },
  metadata: {},
  slug: null,
  singleUse: null,
};

const survey = (type: TSurvey["type"], settings: Partial<TSurvey>, name = "Survey") =>
  ({ type, name, ...settings }) as TSurvey;

describe("a survey save and the settings its Survey link owns", () => {
  test("a link survey's save keeps every stored one and leaves them all out of the write", () => {
    const saved = keepSurveyLinkSettings(survey("link", STALE, "Renamed"), survey("link", STORED));

    expect(saved).toEqual({ type: "link", name: "Renamed", ...STORED });
    expect(withoutSurveyLinkSettings("link", { name: "Renamed", ...STALE })).toEqual({ name: "Renamed" });
  });

  test("an app survey saves its own reCAPTCHA", () => {
    const recaptcha = { enabled: true, threshold: 0.5 };
    const incoming = survey("app", { recaptcha });

    expect(keepSurveyLinkSettings(incoming, survey("app", STORED)).recaptcha).toEqual(recaptcha);
    expect(withoutSurveyLinkSettings("app", { recaptcha })).toEqual({ recaptcha });
  });
});
