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

/**
 * Wait until a backend is blocked by the transaction running on backend `holderPid`, so a test releases
 * its competing transaction only once the save under test is waiting for exactly that one. Time alone
 * would also pass if the save were slow, and any other waiting lock could satisfy a looser check.
 */
const waitUntilBlockedBy = async (holderPid: number): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: bigint }[]>`
      SELECT count(*) AS waiting FROM pg_stat_activity WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))`;
    if (Number(waiting) > 0) return;
    await pause(25);
  }
  throw new Error("The save never blocked on the transaction it was expected to wait for.");
};

const backendPid = async (tx: Pick<typeof prisma, "$queryRaw">): Promise<number> => {
  const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return pid;
};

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

  test("is refused when a payload lists languages but marks none as the default", async () => {
    await prisma.response.create({ data: { surveyId } });
    const survey = await loadSurvey();
    const noDefault: TSurvey = {
      ...survey,
      languages: survey.languages.map((surveyLanguage) => ({ ...surveyLanguage, default: false })),
    };

    await expect(updateSurveyInternal(noDefault, true)).rejects.toThrow(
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
    let responseInserted: (pid: number) => void = () => undefined;
    const inserted = new Promise<number>((resolve) => {
      responseInserted = resolve;
    });

    // The response row exists in this transaction but is not committed: the count cannot see it.
    const responseTransaction = prisma.$transaction(async (tx) => {
      await tx.response.create({ data: { surveyId } });
      responseInserted(await backendPid(tx));
      await responseMayCommit;
    });

    try {
      const responsePid = await inserted;
      // Without the row lock the save would count zero responses and finish instead of waiting.
      const saveOutcome = updateSurveyInternal(withDefault(survey, "de"), true).then(
        () => "saved",
        (error: Error) => error.message
      );
      await waitUntilBlockedBy(responsePid);

      releaseResponse();
      await responseTransaction;

      expect(await saveOutcome).toBe(
        "The default language cannot be changed because this survey already has responses."
      );
      expect(await storedDefaultCode()).toBe("en");
    } finally {
      releaseResponse();
      await responseTransaction.catch(() => undefined);
    }
  });

  test("decides from the stored default, not from the one the save read first", async () => {
    // A save whose payload keeps `en` reads the survey, then waits behind another save that moves the
    // default to `de` and a response that lands in between. It must see `de`, count the response and refuse.
    const survey = await loadSurvey();
    let releaseOther: () => void = () => undefined;
    const otherMayCommit = new Promise<void>((resolve) => {
      releaseOther = resolve;
    });
    let otherHolds: (pid: number) => void = () => undefined;
    const holding = new Promise<number>((resolve) => {
      otherHolds = resolve;
    });

    const other = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"survey-language:" + surveyId}))`;
      otherHolds(await backendPid(tx));
      await otherMayCommit;
      await tx.surveyLanguage.updateMany({ where: { surveyId }, data: { default: false } });
      await tx.surveyLanguage.updateMany({
        where: { surveyId, language: { code: "de" } },
        data: { default: true },
      });
      await tx.response.create({ data: { surveyId } });
    });

    try {
      const otherPid = await holding;
      const saveOutcome = updateSurveyInternal(withDefault(survey, "en"), true).then(
        () => "saved",
        (error: Error) => error.message
      );
      // Only now has the save read the survey with default `en` and asked for the save lock.
      await waitUntilBlockedBy(otherPid);

      releaseOther();
      await other;

      expect(await saveOutcome).toBe(
        "The default language cannot be changed because this survey already has responses."
      );
      expect(await storedDefaultCode()).toBe("de");
    } finally {
      releaseOther();
      await other.catch(() => undefined);
    }
  });
});
