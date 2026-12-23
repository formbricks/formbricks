import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TActionClass } from "@formbricks/types/action-classes";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { lockSurveyVisibility } from "@/lib/authzed/survey";
import { SurveyLinkedCreativesError } from "@/modules/ee/creatives/lib/linked-creatives";
import { mockActionClass, mockSurveyOutput, updateSurveyInput } from "./__mock__/survey.mock";
import { updateSurvey } from "./service";

/**
 * Single-use and PIN-protected surveys can't be a creative's Destination, so turning either on for
 * a survey that linked creatives open is refused (409) — before anything is written, and again under the
 * lock a creative link takes, inside the write's transaction.
 */

vi.mock("@/lib/actionClass/service", () => ({ getActionClasses: vi.fn() }));
vi.mock("@/lib/feedback-source/mapping-reconciliation", () => ({
  scheduleFeedbackSourceReconciliation: vi.fn(),
}));
vi.mock("@/lib/authzed/survey", () => ({ lockSurveyVisibility: vi.fn() }));

const linked = [{ id: "clcr1234567890123456789012", name: "Feedback tab" }];

const singleUseOn = { ...updateSurveyInput, singleUse: { enabled: true, isEncrypted: true } } as TSurvey;
const pinOn = { ...updateSurveyInput, pin: "1234" } as TSurvey;

const stored = (overrides: Partial<typeof mockSurveyOutput> = {}) => {
  const row = { ...mockSurveyOutput, ...overrides };
  vi.mocked(prisma.survey.findUnique).mockResolvedValue(row);
  vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(row);
};

beforeEach(() => {
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.survey.update).mockResolvedValue(mockSurveyOutput);
  vi.mocked(getActionClasses).mockResolvedValue([mockActionClass] as TActionClass[]);
  vi.mocked(lockSurveyVisibility).mockReset();
  stored();
});

describe("updateSurvey with creatives opening the survey", () => {
  test.each([
    ["single-use links", singleUseOn, "singleUse"],
    ["a PIN", pinOn, "pin"],
  ])("refuses to turn on %s, naming the creatives, and writes nothing", async (_label, input, change) => {
    vi.mocked(prisma.creative.findMany).mockResolvedValue(linked as never);

    const refusal = await updateSurvey(input).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
    expect(refusal).toMatchObject({ statusCode: 409, blockedChange: change, creatives: linked });
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("re-checks under the lock a creative link takes, so one linked meanwhile still refuses", async () => {
    vi.mocked(prisma.creative.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce(linked as never);

    await expect(updateSurvey(singleUseOn)).rejects.toBeInstanceOf(SurveyLinkedCreativesError);
    expect(lockSurveyVisibility).toHaveBeenCalledWith(prisma, mockSurveyOutput.id);
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("turns single-use on when no creative opens the survey", async () => {
    vi.mocked(prisma.creative.findMany).mockResolvedValue([] as never);

    await updateSurvey(singleUseOn);

    expect(prisma.survey.update).toHaveBeenCalled();
  });

  test("checks nothing for a save that leaves single-use and the PIN as they were", async () => {
    stored({ pin: "1234" });

    await updateSurvey(pinOn);
    await updateSurvey(updateSurveyInput);

    expect(prisma.creative.findMany).not.toHaveBeenCalled();
    expect(prisma.survey.update).toHaveBeenCalledTimes(2);
  });
});

describe("updateSurvey turning an Intercept survey into a Link survey", () => {
  // `findPopupsShowingSurvey` filters on the stored content in SQL: only Pop-ups with a Survey item come back.
  const popup = { id: "clpopup12345678901234567890", name: "Spring sale" };
  const storedType = (type: "app" | "link") =>
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValue({ type });

  test("refuses while a Pop-up shows the survey, naming it, and writes nothing", async () => {
    stored({ type: "app" });
    storedType("app");
    vi.mocked(prisma.$queryRaw).mockResolvedValue([popup]);

    const refusal = await updateSurvey(updateSurveyInput).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
    expect(refusal).toMatchObject({ statusCode: 409, blockedChange: "linkType", creatives: [popup] });
    expect((refusal as Error).message).toContain('"Spring sale"');
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("decides under the lock on the stored type, so a survey turned Intercept meanwhile still refuses", async () => {
    // Read as a link survey before the transaction; stored as an Intercept survey a Pop-up shows by then.
    stored({ type: "link" });
    storedType("app");
    vi.mocked(prisma.$queryRaw).mockResolvedValue([popup]);

    await expect(updateSurvey(updateSurveyInput)).rejects.toBeInstanceOf(SurveyLinkedCreativesError);
    expect(lockSurveyVisibility).toHaveBeenCalledWith(prisma, mockSurveyOutput.id);
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("goes through when no Pop-up shows the survey", async () => {
    stored({ type: "app" });
    storedType("app");
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    await updateSurvey(updateSurveyInput);

    expect(prisma.survey.update).toHaveBeenCalled();
  });

  test("looks no Pop-up up for a link survey that stays one", async () => {
    storedType("link");

    await updateSurvey(updateSurveyInput);

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.survey.update).toHaveBeenCalled();
  });
});
