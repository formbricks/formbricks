import { describe, expect, test } from "vitest";
import { getEmailStyleNotice } from "./email-style-notice";

const kit = { id: "kit-1", name: "Retail Banking" };

describe("getEmailStyleNotice", () => {
  test("custom styling on: names the survey's kit and links owners and managers to its Email tab", () => {
    expect(
      getEmailStyleNotice({
        isCustomStylingOn: true,
        organizationId: "org-1",
        brandKit: kit,
        canEditBrandKits: true,
      })
    ).toEqual({
      kitName: "Retail Banking",
      look: "kit",
      editEmailStyleHref: "/organizations/org-1/brand-kits/kit-1?tab=email",
    });
  });

  test("custom styling on, for someone who can't edit kits: the notice shows without the link", () => {
    expect(
      getEmailStyleNotice({
        isCustomStylingOn: true,
        organizationId: "org-1",
        brandKit: kit,
        canEditBrandKits: false,
      })
    ).toEqual({ kitName: "Retail Banking", look: "kit", editEmailStyleHref: null });
  });

  test("custom styling off: no notice", () => {
    expect(
      getEmailStyleNotice({
        isCustomStylingOn: false,
        organizationId: "org-1",
        brandKit: kit,
        canEditBrandKits: true,
      })
    ).toBeNull();
  });

  // A kit can keep its survey emails in Formbricks' look (ADR 0098 update). Then they never look like the
  // kit, whatever the survey's styling, so the notice says so either way.
  test.each([
    ["custom styling on", true],
    ["custom styling off", false],
  ])(
    "the kit keeps survey emails in Formbricks' look, %s: says so, with the link",
    (_label, isCustomStylingOn) => {
      expect(
        getEmailStyleNotice({
          isCustomStylingOn,
          organizationId: "org-1",
          brandKit: { ...kit, styleSurveyEmails: false },
          canEditBrandKits: true,
        })
      ).toEqual({
        kitName: "Retail Banking",
        look: "formbricks",
        editEmailStyleHref: "/organizations/org-1/brand-kits/kit-1?tab=email",
      });
    }
  );

  test("the kit styles its survey emails and custom styling is off: no notice", () => {
    expect(
      getEmailStyleNotice({
        isCustomStylingOn: false,
        organizationId: "org-1",
        brandKit: { ...kit, styleSurveyEmails: true },
        canEditBrandKits: true,
      })
    ).toBeNull();
  });
});
