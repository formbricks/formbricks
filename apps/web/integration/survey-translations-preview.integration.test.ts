import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as previewTranslations } from "@/app/api/internal/surveys/[surveyId]/translations/preview/route";
import { type TApiOwner, callRoute, seedOwner, signIn } from "@/integration/api-routes";
import { resetDb } from "@/integration/reset-db";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { SURVEY_IMPORT_MAX_BODY_BYTES } from "@/modules/survey/import/limits";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { writeTranslationsWorkbook } from "@/modules/survey/translations-excel/write";

/**
 * `POST /api/internal/surveys/{surveyId}/translations/preview` against real Postgres and SpiceDB: a
 * signed-in member of another workspace gets the generic 403, before the route reads the workbook. A file
 * the route answers 415 for once it looks at it proves the order — authorization runs first, so a foreign
 * caller cannot learn whether their file is even a translations workbook.
 *
 * The upload worker that reads the workbook is a Next.js worker and does not load under bare Vitest, so
 * the within-workspace preview itself is covered by the route's unit tests and the Playwright spec.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

const t = createIcuTranslate("en-US");

let owner: TApiOwner;
let other: TApiOwner;
let otherSurveyId: string;

beforeEach(async () => {
  await resetDb();
  owner = await seedOwner("preview-owner");
  other = await seedOwner("preview-other");
  ({ id: otherSurveyId } = await prisma.survey.create({
    data: {
      name: "Another workspace's survey",
      type: "link",
      status: "draft",
      workspaceId: other.workspaceId,
      blocks: EVERY_TEXT_SURVEY.blocks,
    },
    select: { id: true },
  }));
});

const workbookFile = (surveyId: string) => {
  const survey = { ...EVERY_TEXT_SURVEY, id: surveyId, workspaceId: other.workspaceId };
  const bytes = writeTranslationsWorkbook({ survey, t, locale: "en-US" });
  return new File([new Uint8Array(bytes)], "translations.xlsx");
};

const preview = (surveyId: string, file: File, cookie: string) => {
  const formData = new FormData();
  formData.append("file", file);
  return callRoute(previewTranslations, {
    method: "POST",
    path: `/api/internal/surveys/${surveyId}/translations/preview`,
    params: { surveyId },
    cookie,
    formData,
  });
};

describe("a translations preview of another workspace's survey", () => {
  test("is refused with the generic 403, before the workbook is read", async () => {
    const cookie = await signIn(owner);

    const valid = await preview(otherSurveyId, workbookFile(otherSurveyId), cookie);
    expect(valid.status, JSON.stringify(valid.body)).toBe(403);
    expect(valid.body).toMatchObject({
      status: 403,
      detail: "You are not authorized to access this resource",
    });

    // A file the route answers 415 for once it looks at it: the 403 proves authorization runs first.
    const notAWorkbook = new File(["a,b,c"], "notes.csv", { type: "text/csv" });
    const refused = await preview(otherSurveyId, notAWorkbook, cookie);
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(refused.body).not.toHaveProperty("data");
  });

  test("refuses a body past the route's own limit", async () => {
    const cookie = await signIn(other);
    const oversized = new File([new Uint8Array(SURVEY_IMPORT_MAX_BODY_BYTES + 1)], "translations.xlsx");

    const response = await preview(otherSurveyId, oversized, cookie);

    expect(response.status, JSON.stringify(response.body)).toBe(413);
  });
});
