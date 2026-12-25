import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { toDesiredEmbeddedFields } from "@formbricks/types/embedded-data-mapping";
import { resetDb } from "@/integration/reset-db";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";

/**
 * The Embedded Data write bridge against real Postgres (ENG-1978).
 *
 * The reconcile is the only thing keeping the tables in step with what the editor saved, and every
 * rule it enforces is about database state: the unique constraint on `(surveyId, storageKey)`, the
 * cascade when a survey goes, and the ordering needed for a replaced field. The unit suite mocks
 * `@formbricks/database`, so none of that is visible there.
 */

/**
 * Two request-scoped boundaries the copy flow reaches that a node test has no request for: the i18n
 * instance resolves the viewer's locale from the session/headers, and the quota gate calls the
 * enterprise licence service. Neither has anything to do with Embedded Data — they are stubbed so the
 * copy can run, not to change what it does.
 */
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: async () => (key: string) => key,
}));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsQuotasEnabled: async () => false,
}));

export const seedSurvey = async (): Promise<{ surveyId: string; workspaceId: string }> => {
  const organization = await prisma.organization.create({ data: { name: "Reconcile Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Reconcile Workspace", organizationId: organization.id },
  });
  const survey = await prisma.survey.create({ data: { name: "Survey", workspaceId: workspace.id } });
  return { surveyId: survey.id, workspaceId: workspace.id };
};

/** What the survey actually has, in the shape the assertions care about. */
export const readFields = async (surveyId: string) =>
  prisma.surveyEmbeddedData
    .findMany({
      where: { surveyId },
      orderBy: { storageKey: "asc" },
      select: {
        storageKey: true,
        embeddedData: {
          select: { name: true, source: true, dataType: true, defaultValue: true, key: true, surveyId: true },
        },
      },
    })
    .then((links) =>
      links.map((link) => ({
        storageKey: link.storageKey,
        ...link.embeddedData,
      }))
    );

/** Stored positions, read back the way `selectSurveyEmbeddedDataLinks` reads them. */
export const readOrder = async (surveyId: string) =>
  prisma.surveyEmbeddedData
    .findMany({
      where: { surveyId },
      orderBy: [{ order: "asc" }, { storageKey: "asc" }],
      select: { storageKey: true, order: true },
    })
    .then((links) => links.map((link) => [link.storageKey, link.order]));

export const reconcile = (
  surveyId: string,
  workspaceId: string,
  legacy: Parameters<typeof toDesiredEmbeddedFields>[0]
) => prisma.$transaction((tx) => reconcileEmbeddedData(tx, { surveyId, workspaceId, patch: legacy }));

beforeEach(async () => {
  await resetDb();
});

/** A minimal but valid survey body — `updateSurvey` runs the payload through `ZSurvey`. */
export const BLOCKS = [
  {
    id: "clbk1234567890123456789013",
    name: "Main Block",
    elements: [
      {
        id: "satisfaction",
        type: "openText",
        headline: { default: "What should we improve?" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];
