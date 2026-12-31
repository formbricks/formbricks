import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST } from "@/app/api/v1/client/[workspaceId]/responses/route";
import { verifyRecaptchaToken } from "@/app/api/v2/client/[workspaceId]/responses/lib/recaptcha";
import { getSurveyLinkId } from "@/integration/distribution-fixture";
import { countQueries, describeStatements } from "@/integration/query-count";
import { seedResponseFixture, seedResponses } from "@/integration/query-count-fixture";
import { resetDb } from "@/integration/reset-db";
import { getEnterpriseLicense } from "@/modules/ee/license-check/lib/license";

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: false,
  IS_RECAPTCHA_CONFIGURED: true,
}));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: vi.fn(() =>
    Promise.resolve({
      active: true,
      status: "active",
      features: { contacts: true, spamProtection: true },
    })
  ),
}));
vi.mock("@/app/api/v2/client/[workspaceId]/responses/lib/recaptcha", () => ({
  verifyRecaptchaToken: vi.fn(() => Promise.resolve(true)),
}));

const prepareSubmission = async () => {
  vi.clearAllMocks();
  await resetDb();
  const fixture = await seedResponseFixture();
  const { organizationId, workspaceId, surveyId } = fixture;
  const [previous] = await seedResponses(fixture, 1);
  const userId = `userId-${previous}`;
  await prisma.surveyQuota.update({
    where: { id: fixture.quotaId },
    data: { logic: { connector: "and", conditions: [] } },
  });
  await prisma.organizationBilling.create({
    data: { organizationId, limits: { workspaces: 3, monthly: { responses: 1500 } } },
  });
  await prisma.distribution.update({
    where: { id: await getSurveyLinkId(surveyId) },
    data: { recaptcha: { enabled: true, threshold: 0.5 } },
  });

  const request = new NextRequest(`http://localhost/api/v1/client/${workspaceId}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      surveyId,
      userId,
      finished: true,
      markLowQuality: true,
      data: {},
      recaptchaToken: "test-token",
    }),
  });
  return { fixture, userId, submit: () => POST(request, { params: Promise.resolve({ workspaceId }) }) };
};

test("a finished v1 link response with userId and reCAPTCHA reads each record once", async () => {
  const { fixture, userId, submit } = await prepareSubmission();
  const { result, statements } = await countQueries(submit);

  expect(result.status).toBe(200);
  const { data } = (await result.json()) as { data: { id: string } };
  expect(data).toEqual({ id: expect.any(String), quotaFull: false });
  expect(verifyRecaptchaToken).toHaveBeenCalledWith("test-token", 0.5);
  const stored = await prisma.response.findUniqueOrThrow({
    where: { id: data.id },
    select: {
      outcome: true,
      contactAttributes: true,
      quotaLinks: { select: { quotaId: true, status: true } },
    },
  });
  expect(stored.outcome).toBe("lowQuality");
  expect(stored.quotaLinks).toEqual([{ quotaId: fixture.quotaId, status: "screenedIn" }]);
  expect(stored.contactAttributes).toMatchObject({ userId });
  // Count nested Prisma reads too. A relation filter can hide one inside a contact lookup.
  for (const table of ["Workspace", "Organization", "OrganizationBilling", "Contact"]) {
    const reads = statements.filter((sql) => sql.includes(`FROM "public"."${table}"`));
    expect(reads, `${statements.length} statements\n${describeStatements(statements)}`).toHaveLength(1);
  }
  // The transactional FOR SHARE guard authorizes the link without reloading workspace data.
  expect(
    statements.filter((sql) => sql.includes('FROM "Workspace"') && sql.includes("FOR SHARE"))
  ).toHaveLength(1);
  expect(getEnterpriseLicense).toHaveBeenCalledTimes(1);
});

test("a workspace unlinked during reCAPTCHA no longer identifies the respondent", async () => {
  const { fixture, submit } = await prepareSubmission();
  vi.mocked(verifyRecaptchaToken).mockImplementationOnce(async () => {
    await prisma.workspace.update({ where: { id: fixture.workspaceId }, data: { contactDirectoryId: null } });
    return true;
  });

  const result = await submit();
  expect(result.status).toBe(200);
  const { data } = (await result.json()) as { data: { id: string } };
  const stored = await prisma.response.findUniqueOrThrow({
    where: { id: data.id },
    select: { contactId: true, contactAttributes: true },
  });
  expect(stored).toEqual({ contactId: null, contactAttributes: null });
});
