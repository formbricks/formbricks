import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getContinuedResponse } from "./continued-response";

vi.mock("server-only", () => ({}));
// Which fields the survey's logic or recall reads is `field-use`'s subject; here it is `plan` alone.
vi.mock("@/modules/survey/lib/field-use", () => ({ getBrowserReadStorageKeys: () => new Set(["plan"]) }));

const survey = {
  id: "survey0000000000000001",
  blocks: [{ id: "block1", elements: [{ id: "q1" }, { id: "q2" }] }],
} as unknown as TSurvey;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getContinuedResponse", () => {
  test("continues collected choice identities only for current answers, without other response metadata", async () => {
    prisma.response.findUnique.mockResolvedValue({
      id: "r1",
      finished: false,
      data: { q1: ["Same", "Same"], q2: "Legacy", removedQuestion: "old" },
      ttc: {},
      language: "de",
      meta: {
        ipAddress: "192.0.2.1",
        choiceIds: { q1: ["known-choice", "other"], q2: ["wrong", "shape"], removedQuestion: ["other"] },
      },
    } as never);

    expect(await getContinuedResponse("r1", survey)).toEqual({
      continuedResponse: {
        id: "r1",
        data: { q1: ["Same", "Same"], q2: "Legacy" },
        ttc: {},
        language: "de",
        choiceIds: { q1: ["known-choice", "other"] },
      },
      embeddedData: {},
    });
  });

  test.each([
    ["gone", null],
    ["finished", { id: "r1", finished: true, data: {}, ttc: {}, language: null }],
  ])("answers null when the response is %s", async (_label, row) => {
    prisma.response.findUnique.mockResolvedValue(row as never);

    expect(await getContinuedResponse("r1", survey)).toBeNull();
  });

  test("hands over the current questions' answers and time, the language, and the fields the browser reads", async () => {
    prisma.response.findUnique.mockResolvedValue({
      id: "r1",
      finished: false,
      data: { q1: "yes", removedQuestion: "old", plan: "pro", mailTo: "a@example.com" },
      ttc: { q1: 1200, removedQuestion: 300 },
      language: "de",
    } as never);

    expect(await getContinuedResponse("r1", survey)).toEqual({
      continuedResponse: {
        id: "r1",
        data: { q1: "yes" },
        ttc: { q1: 1200 },
        language: "de",
      },
      embeddedData: { plan: "pro" },
    });
  });
});
