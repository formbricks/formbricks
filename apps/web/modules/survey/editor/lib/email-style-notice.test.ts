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
    ).toEqual({ kitName: "Retail Banking", editEmailStyleHref: null });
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
});
