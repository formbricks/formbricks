import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { getOrganizationBranding, updateOrganizationBranding } from "./organization";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({
  prisma: { organization: { findUnique: vi.fn(), update: vi.fn() } },
}));

const ORG_ID = "clorg11111111111111111111";
const select = { linkSurveyBranding: true, inAppSurveyBranding: true, emailBranding: true };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getOrganizationBranding", () => {
  test("reads the organization's three branding columns", async () => {
    vi.mocked(prisma.organization.findUnique).mockResolvedValue({
      linkSurveyBranding: false,
      inAppSurveyBranding: true,
      emailBranding: false,
    } as never);

    expect(await getOrganizationBranding(ORG_ID)).toEqual({
      linkSurveyBranding: false,
      inAppSurveyBranding: true,
      emailBranding: false,
    });
    expect(prisma.organization.findUnique).toHaveBeenCalledWith({ where: { id: ORG_ID }, select });
  });

  test("answers null for an organization that does not exist", async () => {
    vi.mocked(prisma.organization.findUnique).mockResolvedValue(null);
    expect(await getOrganizationBranding(ORG_ID)).toBeNull();
  });
});

describe("updateOrganizationBranding", () => {
  test("writes only the fields asked for", async () => {
    vi.mocked(prisma.organization.update).mockResolvedValue({
      linkSurveyBranding: true,
      inAppSurveyBranding: true,
      emailBranding: false,
    } as never);

    expect(await updateOrganizationBranding(ORG_ID, { emailBranding: false })).toEqual({
      linkSurveyBranding: true,
      inAppSurveyBranding: true,
      emailBranding: false,
    });
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: ORG_ID },
      data: { linkSurveyBranding: undefined, inAppSurveyBranding: undefined, emailBranding: false },
      select,
    });
  });

  test("turns a Prisma error into a DatabaseError", async () => {
    vi.mocked(prisma.organization.update).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Record not found", { code: "P2025", clientVersion: "x" })
    );
    await expect(updateOrganizationBranding(ORG_ID, { inAppSurveyBranding: false })).rejects.toThrow(
      DatabaseError
    );
  });
});
