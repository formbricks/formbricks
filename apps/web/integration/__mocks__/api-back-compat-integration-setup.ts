import { beforeEach, expect } from "vitest";
import { prisma } from "@formbricks/database";
import { toDesiredEmbeddedFields } from "@formbricks/types/embedded-data-mapping";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { patchV3Survey } from "@/app/api/v3/surveys/patch-entry";
import { V3SurveyStoredDocumentError } from "@/app/api/v3/surveys/patch-write-outcomes";
import { V3SurveyReferenceValidationError } from "@/app/api/v3/surveys/reference-validation";
import { resetDb } from "@/integration/reset-db";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";

/**
 * Management API back-compat for Embedded Data, against real Postgres.
 *
 * Two things only a real database can show, and neither is covered anywhere else:
 *
 * 1. **What v1 and v2 keep serving.** ENG-2404 dropped the `hiddenFields` / `variables` columns, so
 *    `transformPrismaSurvey` derives both from the rows it inlines as `embeddedFields`. What can
 *    regress is the *shape* of that projection and whether it still describes the stored rows — at
 *    which point v1 and v2 would describe a survey the app itself no longer agrees with. These tests
 *    are what makes that a checked property rather than a convention.
 *
 * 2. **Which names a write may newly declare (ENG-1839).** The guard is grandfathered, so its
 *    behaviour depends on what the survey already holds — which means a fixture with real stored rows
 *    is the only honest way to test it. The table in `api-back-compat.integration.test.ts` is the contract an integrator (and the MCP
 *    `patch_survey` tool, which comes through this same path) actually meets.
 */

/** A variable's storage key is its cuid, so a rename moves the name but never the address. */
export const VARIABLE_ID = "clvar123456789012345678902";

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

export const seedSurvey = async (legacy?: {
  variables?: unknown[];
  hiddenFields?: { enabled: boolean; fieldIds?: string[] };
}): Promise<TSurvey> => {
  const organization = await prisma.organization.create({ data: { name: "Back-compat Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Back-compat Workspace", organizationId: organization.id },
  });
  const survey = await prisma.survey.create({
    data: {
      name: "Back-compat Survey",
      type: "link",
      status: "draft",
      workspaceId: workspace.id,
      blocks: BLOCKS,
    },
    select: { id: true },
  });

  // The survey's fields exist only as rows (ENG-2404): write them the way a legacy save would.
  await prisma.$transaction((tx) =>
    reconcileEmbeddedData(tx, {
      surveyId: survey.id,
      workspaceId: workspace.id,
      patch: { variables: legacy?.variables as never, hiddenFields: legacy?.hiddenFields },
    })
  );

  // Read back AFTER the reconcile, because `survey` above predates the rows. Both write boundaries
  // take a loaded survey as `existing`, and since ENG-3228 the naming guard reads its `embeddedFields`
  // rather than its columns — so a fixture holding the pre-reconcile object would grandfather nothing
  // and refuse names every real caller may send.
  return readAsLegacyApi(survey.id);
};

/**
 * The survey as `GET /api/v1/management/surveys/{id}` and the v2 equivalent serve it. Both read
 * through `selectSurvey`, whose Embedded Data join `transformPrismaSurvey` derives `hiddenFields` and
 * `variables` from, so this is the payload an integration written before V1 parses.
 */
export const readAsLegacyApi = async (surveyId: string): Promise<TSurvey> =>
  prisma.survey
    .findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
    .then((survey) => transformPrismaSurvey<TSurvey>(survey));

/** The rows, in the shape `toDesiredEmbeddedFields` produces, so columns and rows can be compared. */
const readRows = async (surveyId: string) =>
  prisma.surveyEmbeddedData
    .findMany({
      where: { surveyId },
      orderBy: [{ order: "asc" }, { storageKey: "asc" }],
      select: {
        storageKey: true,
        embeddedData: {
          select: {
            name: true,
            source: true,
            dataType: true,
            defaultValue: true,
            // Part of what `toDesiredEmbeddedFields` describes since ENG-3228, and part of what a
            // legacy write must not change: every column-derived field is local and unlocked.
            locked: true,
            key: true,
          },
        },
      },
    })
    .then((links) => links.map(({ storageKey, embeddedData }) => ({ storageKey, ...embeddedData })));

/**
 * The assertion that catches drift: what the served legacy keys say, turned into rows, must equal the
 * rows actually stored. A projection that stopped describing the rows fails here.
 */
export const expectNoDrift = async (surveyId: string) => {
  const served = await readAsLegacyApi(surveyId);
  const fromColumns = toDesiredEmbeddedFields({
    variables: served.variables,
    hiddenFields: served.hiddenFields,
  });

  expect(await readRows(surveyId)).toEqual(fromColumns);
};

/**
 * Runs a patch and reports whether the naming guard refused it, so the table reads as a table.
 *
 * The two refusals are reported separately because they are not the same answer: `refused` means the
 * request was evaluated and rejected, `storedSurveyRefused` (ENG-3070) means it never was, because
 * the survey already on disk does not satisfy the contract. Both are 422s; only the first is the
 * caller's to fix.
 */
export const patchOutcome = async (
  survey: TSurvey,
  document: Parameters<typeof patchV3Survey>[1],
  requestId: string
): Promise<
  "accepted" | { refused: (string | undefined)[] } | { storedSurveyRefused: (string | undefined)[] }
> => {
  try {
    await patchV3Survey(survey, document, { requestId });
    return "accepted";
  } catch (error) {
    if (error instanceof V3SurveyStoredDocumentError) {
      return { storedSurveyRefused: error.invalidParams.map((param) => param.code) };
    }
    if (error instanceof V3SurveyReferenceValidationError) {
      return { refused: error.invalidParams.map((param) => param.code) };
    }
    throw error;
  }
};

beforeEach(async () => {
  await resetDb();
});
