import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { selectSurvey, updateSurveyInternal } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";

/**
 * A default-language change on save, against real Postgres.
 *
 * Changing a survey's default language rewrites which language each stored text is in, so a save that
 * does it must not land once a response exists. The check and the write share one transaction behind a
 * row lock on the survey: a response insert takes a share lock on its survey row through the foreign
 * key, so a response that is mid-insert is waited for and counted. Only a real database shows that
 * ordering; the unit suite mocks Prisma.
 */

const BLOCKS = [
  {
    id: "clbk1234567890123456780001",
    name: "Main Block",
    elements: [
      {
        id: "feedback",
        type: "openText",
        headline: { default: "How was it?", de: "Wie war es?" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

let workspaceId: string;
let surveyId: string;

const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "Default language Org" } });
  ({ workspaceId } = await createWorkspaceWithContactDirectory(organization.id, "Default language WS"));
  const en = await prisma.language.create({ data: { code: "en", workspaceId }, select: { id: true } });
  const de = await prisma.language.create({ data: { code: "de", workspaceId }, select: { id: true } });
  surveyId = (
    await prisma.survey.create({
      data: {
        name: "Draft with two languages",
        type: "link",
        status: "draft",
        workspaceId,
        blocks: BLOCKS as never,
        languages: {
          create: [
            { languageId: en.id, default: true, enabled: true },
            { languageId: de.id, default: false, enabled: true },
          ],
        },
      },
      select: { id: true },
    })
  ).id;
};

const loadSurvey = async (): Promise<TSurvey> =>
  prisma.survey
    .findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
    .then((survey) => transformPrismaSurvey<TSurvey>(survey));

/** The survey as saved after moving the default to `code`: only the flags change, which is all this test needs. */
const withDefault = (survey: TSurvey, code: string): TSurvey => ({
  ...survey,
  languages: survey.languages.map((surveyLanguage) => ({
    ...surveyLanguage,
    default: surveyLanguage.language.code === code,
  })),
});

const storedDefaultCode = async (): Promise<string | undefined> =>
  (
    await prisma.surveyLanguage.findFirst({
      where: { surveyId, default: true },
      select: { language: { select: { code: true } } },
    })
  )?.language.code;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a default language change on save", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  test("is saved while the survey has no responses", async () => {
    const survey = await loadSurvey();

    await updateSurveyInternal(withDefault(survey, "de"), true);

    expect(await storedDefaultCode()).toBe("de");
  });

  test("is refused once the survey has a response", async () => {
    await prisma.response.create({ data: { surveyId } });
    const survey = await loadSurvey();

    await expect(updateSurveyInternal(withDefault(survey, "de"), true)).rejects.toThrow(
      "The default language cannot be changed because this survey already has responses."
    );

    expect(await storedDefaultCode()).toBe("en");
  });

  test("waits for a response that is mid-insert, then is refused", async () => {
    const survey = await loadSurvey();
    let releaseResponse: () => void = () => undefined;
    const responseMayCommit = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    let responseInserted: () => void = () => undefined;
    const inserted = new Promise<void>((resolve) => {
      responseInserted = resolve;
    });

    // The response row exists in this transaction but is not committed: the count cannot see it.
    const responseTransaction = prisma.$transaction(async (tx) => {
      await tx.response.create({ data: { surveyId } });
      responseInserted();
      await responseMayCommit;
    });
    await inserted;

    let saveSettled = false;
    const save = updateSurveyInternal(withDefault(survey, "de"), true).finally(() => {
      saveSettled = true;
    });
    // Without the row lock the save would count zero responses and finish here.
    const saveOutcome = save.then(
      () => "saved",
      (error: Error) => error.message
    );
    await pause(500);
    expect(saveSettled).toBe(false);

    releaseResponse();
    await responseTransaction;

    expect(await saveOutcome).toBe(
      "The default language cannot be changed because this survey already has responses."
    );
    expect(await storedDefaultCode()).toBe("en");
  });

  test("makes a response that arrives during the save wait for it", async () => {
    // Hold the survey row the way the save does, and show a response insert queues behind it.
    let releaseSave: () => void = () => undefined;
    const saveMayCommit = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });

    const saveTransaction = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Survey" WHERE "id" = ${surveyId} FOR UPDATE`;
      locked();
      await saveMayCommit;
    });
    await lockTaken;

    let responseSettled = false;
    const response = prisma.response.create({ data: { surveyId } }).finally(() => {
      responseSettled = true;
    });
    await pause(500);
    expect(responseSettled).toBe(false);

    releaseSave();
    await saveTransaction;
    await response;
    expect(responseSettled).toBe(true);
  });
});
