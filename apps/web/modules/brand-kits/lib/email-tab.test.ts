import { describe, expect, test } from "vitest";
import {
  getEmailLogoShown,
  getInitialEditorTab,
  toEmailLogo,
  toFooterDraft,
  toStyleSurveyEmails,
} from "./email-tab";

const SURVEY_LOGO = { url: "/storage/clkit/public/kit-logo.png", bgColor: "#f8f8f8" };

describe("getEmailLogoShown", () => {
  test("shows the survey logo while the email logo follows it", () => {
    expect(getEmailLogoShown(null, SURVEY_LOGO, false)).toEqual({ url: SURVEY_LOGO.url });
    expect(getEmailLogoShown({ type: "survey" }, SURVEY_LOGO, false)).toEqual({ url: SURVEY_LOGO.url });
  });

  test("shows no logo while following a survey style that hides its logo, or has none", () => {
    expect(getEmailLogoShown(null, SURVEY_LOGO, true)).toBeNull();
    expect(getEmailLogoShown(null, null, false)).toBeNull();
  });

  test("shows the email's own logo, or none", () => {
    expect(getEmailLogoShown({ type: "custom", url: "/storage/x/public/e.png" }, SURVEY_LOGO, false)).toEqual(
      { url: "/storage/x/public/e.png" }
    );
    expect(getEmailLogoShown({ type: "none" }, SURVEY_LOGO, false)).toBeNull();
  });
});

describe("toEmailLogo", () => {
  test("an uploaded logo becomes the email's own; a removed one becomes none", () => {
    expect(toEmailLogo({ url: "/storage/x/public/e.png", bgColor: "#fff" })).toEqual({
      type: "custom",
      url: "/storage/x/public/e.png",
    });
    expect(toEmailLogo(null)).toEqual({ type: "none" });
    expect(toEmailLogo({ url: "" })).toEqual({ type: "none" });
  });
});

describe("toFooterDraft", () => {
  test("keeps footer HTML with visible text", () => {
    expect(toFooterDraft("<p>Acme <b>Inc.</b></p>")).toBe("<p>Acme <b>Inc.</b></p>");
  });

  test("an emptied editor follows the survey style again", () => {
    expect(toFooterDraft("<p><br></p>")).toBeNull();
    expect(toFooterDraft('<p class="x">&nbsp; </p>')).toBeNull();
    expect(toFooterDraft("")).toBeNull();
  });
});

describe("getInitialEditorTab", () => {
  test("opens the Email tab for ?tab=email", () => {
    expect(getInitialEditorTab("email")).toBe("email");
  });

  test("opens the first tab otherwise", () => {
    expect(getInitialEditorTab(undefined)).toBe("style");
    expect(getInitialEditorTab("settings")).toBe("style");
    expect(getInitialEditorTab(["email", "x"])).toBe("style");
    expect(getInitialEditorTab("__proto__")).toBe("style");
  });
});

describe("toStyleSurveyEmails", () => {
  // Switched on, the kit stores no choice (on, as a new kit has it); switched off, it stores false.
  test("stores nothing for on and false for off", () => {
    expect(toStyleSurveyEmails(true)).toBeNull();
    expect(toStyleSurveyEmails(false)).toBe(false);
  });
});
