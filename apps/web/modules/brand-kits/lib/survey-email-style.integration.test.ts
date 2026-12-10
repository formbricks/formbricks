import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { getSurveyEmailStyle } from "./survey-email-style";

vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getRemoveBrandingPermission: vi.fn() }));

/**
 * ENG-7912: follow-ups and the verification email wear their survey's kit email style (ADR 0098), with the
 * organization's respondent-email branding switch (ADR 0097). Against real PostgreSQL.
 */
describe("getSurveyEmailStyle", () => {
  let organizationId: string;
  let surveyId: string;

  beforeEach(async () => {
    await resetDb();
    vi.mocked(getRemoveBrandingPermission).mockResolvedValue(true);
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.update({
      where: { id: workspace.defaultBrandKitId! },
      data: {
        styling: { allowStyleOverwrite: true, brandColor: { light: "#cc0000" } },
        email: {
          logo: { type: "custom", url: "https://cdn.example.com/aeg-email.png" },
          cardBackground: "#fafafa",
          footer: "<p>AEG Kundenservice</p>",
        },
      },
      select: { id: true },
    });
    surveyId = (
      await prisma.survey.create({
        data: {
          name: "NPS",
          workspaceId: workspace.id,
          brandKitId: kit.id,
          // The survey's own styling ("Use custom styling for this survey") never reaches its emails.
          styling: { overwriteThemeStyling: true, brandColor: { light: "#00aa00" } },
        },
        select: { id: true },
      })
    ).id;
  }, 120_000);

  test("is the survey's kit email style, not the survey's own styling", async () => {
    expect((await getSurveyEmailStyle(surveyId, organizationId)).emailStyle).toEqual(
      expect.objectContaining({
        brandColor: "#cc0000",
        cardBackgroundColor: "#fafafa",
        logoUrl: "https://cdn.example.com/aeg-email.png",
        footerHtml: "<p>AEG Kundenservice</p>",
        showFormbricksBranding: true,
      })
    );
  });

  test("hides the Formbricks line when the organization switched it off", async () => {
    await prisma.organization.update({ where: { id: organizationId }, data: { emailBranding: false } });

    expect((await getSurveyEmailStyle(surveyId, organizationId)).emailStyle?.showFormbricksBranding).toBe(
      false
    );
  });
});
