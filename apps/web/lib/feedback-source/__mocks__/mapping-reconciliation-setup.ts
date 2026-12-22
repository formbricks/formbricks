import { vi } from "vitest";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";

vi.mock("@formbricks/database", () => ({
  prisma: {
    feedbackSource: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    survey: { findUnique: vi.fn() },
    feedbackSourceFormbricksMapping: {
      count: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

export const scheduled: Array<() => Promise<void>> = [];
vi.mock("next/server", () => ({
  after: vi.fn((cb: () => Promise<void>) => {
    scheduled.push(cb);
  }),
}));

vi.mock("../service", () => ({
  getFeedbackSourcesToReconcile: vi.fn(),
}));
export const SURVEY_ID = "clxxxxxxxxxxxxxxxx003";
export const OTHER_SURVEY_ID = "clxxxxxxxxxxxxxxxx004";

export const buildBlocks = (elements: { id: string; type: string }[]): TSurveyBlock[] =>
  [{ id: "block-1", name: "Block 1", elements }] as unknown as TSurveyBlock[];
