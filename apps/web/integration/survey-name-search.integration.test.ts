import { beforeAll, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { GET } from "@/app/api/v3/surveys/route";
import { callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { resetDb } from "@/integration/reset-db";
import { initialFilters } from "@/modules/survey/list/lib/constants";
import { buildSurveyListSearchParams } from "@/modules/survey/list/lib/v3-surveys-client";

vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal())
);
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

let workspaceId: string;
let apiKey: string;

beforeAll(async () => {
  await resetDb();
  const owner = await seedOwner();
  workspaceId = owner.workspaceId;
  apiKey = await createOwnerApiKey(owner);
  const names = [
    "Promo 50% off",
    "Promo 500 coupons",
    "NPS_2026",
    "NPS-2026 pilot",
    "Path\\Survey",
    "PathSurvey",
  ];
  await prisma.survey.createMany({
    data: names.map((name) => ({ name, workspaceId, type: "link", status: "inProgress" })),
  });
  await synchronizeAuthzedIntegrationFixture();
});

test.each([
  ["50%", "Promo 50% off"],
  ["nps_2026", "NPS_2026"],
  ["%", "Promo 50% off"],
  ["_", "NPS_2026"],
  ["Path\\Survey", "Path\\Survey"],
  ["500", "Promo 500 coupons"],
])("the survey list and v3 count match %s literally", async (name, expected) => {
  const params = buildSurveyListSearchParams({
    workspaceId,
    limit: 20,
    filters: { ...initialFilters, name },
  });
  const response = await callRoute(GET, {
    path: "/api/v3/surveys",
    apiKey,
    query: Object.fromEntries(params),
  });

  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ data: [{ name: expected }], meta: { totalCount: 1 } });
});

test("MCP list_surveys matches an underscore literally regardless of case", async () => {
  const outcome = await callMcpTool({ apiKey }, "list_surveys", {
    workspaceId,
    filter: { name: { contains: "nps_2026" } },
  });

  expect(succeeded(outcome)).toBe(true);
  expect(JSON.parse(toolText(outcome))).toMatchObject({
    data: [{ name: "NPS_2026" }],
    meta: { totalCount: 1 },
  });
});
