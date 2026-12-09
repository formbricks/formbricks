import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { getShowFormbricksBrandingInRespondentEmails } from "./respondent-email-branding";

vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getRemoveBrandingPermission: vi.fn() }));

/**
 * ENG-7912 (ADR 0097): whether respondent emails print "This email was sent via Formbricks" is the
 * organization's switch, honored only while the plan can remove branding. Against real PostgreSQL.
 */
describe("getShowFormbricksBrandingInRespondentEmails", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    vi.mocked(getRemoveBrandingPermission).mockResolvedValue(true);
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("a new organization shows the line", async () => {
    expect(await getShowFormbricksBrandingInRespondentEmails(organizationId)).toBe(true);
  });

  test("an organization that switched it off hides the line", async () => {
    await prisma.organization.update({ where: { id: organizationId }, data: { emailBranding: false } });

    expect(await getShowFormbricksBrandingInRespondentEmails(organizationId)).toBe(false);
  });

  test("the line comes back when the plan no longer removes branding, the stored switch kept", async () => {
    await prisma.organization.update({ where: { id: organizationId }, data: { emailBranding: false } });
    vi.mocked(getRemoveBrandingPermission).mockResolvedValue(false);

    expect(await getShowFormbricksBrandingInRespondentEmails(organizationId)).toBe(true);
    expect(getRemoveBrandingPermission).toHaveBeenCalledWith(organizationId);
  });

  test("an unknown organization shows the line", async () => {
    expect(await getShowFormbricksBrandingInRespondentEmails("clunknown000000000000000")).toBe(true);
  });
});
