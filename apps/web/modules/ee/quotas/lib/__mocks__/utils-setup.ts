import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { TSurveyQuota } from "@formbricks/types/quota";
import { updateResponse } from "@/lib/response/service";
import { evaluateLogic } from "@/lib/surveyLogic/utils";
import { validateInputs } from "@/lib/utils/validate";

// Mock dependencies
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    responseQuotaLink: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
    },
  },
}));

vi.mock("@/lib/response/service", () => ({
  updateResponse: vi.fn(),
}));

vi.mock("@/lib/surveyLogic/utils", () => ({
  evaluateLogic: vi.fn(),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

export type MockTx = {
  responseQuotaLink: {
    deleteMany: ReturnType<typeof vi.fn>;
    createMany: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
    groupBy: ReturnType<typeof vi.fn>;
  };
};
export const asTx = (tx: MockTx) => tx as unknown as Prisma.TransactionClient;
export const mockSurveyId = "survey123";
export const mockResponseId = "response123";
export const mockQuotaId = "quota123";
export const mockEndingCardId = "ending123";

export const mockQuota: TSurveyQuota = {
  id: mockQuotaId,
  createdAt: new Date("2024-01-01"),
  updatedAt: new Date("2024-01-01"),
  surveyId: mockSurveyId,
  name: "Age 18-25 Quota",
  limit: 50,
  logic: {
    connector: "and",
    conditions: [
      {
        id: "c1",
        leftOperand: { type: "element", value: "q1" },
        operator: "isGreaterThanOrEqual",
        rightOperand: { type: "static", value: 18 },
      },
      {
        id: "c2",
        leftOperand: { type: "element", value: "q1" },
        operator: "isLessThanOrEqual",
        rightOperand: { type: "static", value: 25 },
      },
    ],
  },
  action: "endSurvey",
  endingCardId: mockEndingCardId,
  countPartialSubmissions: false,
};

export const mockQuota2: TSurveyQuota = {
  id: "quota456",
  createdAt: new Date("2024-01-01"),
  updatedAt: new Date("2024-01-01"),
  surveyId: mockSurveyId,
  name: "Age 26+ Quota",
  limit: 30,
  logic: {
    connector: "and",
    conditions: [
      {
        id: "c3",
        leftOperand: { type: "element", value: "q1" },
        operator: "isGreaterThan",
        rightOperand: { type: "static", value: 25 },
      },
    ],
  },
  action: "continueSurvey",
  endingCardId: null,
  countPartialSubmissions: true,
};

export let mockTx: MockTx;

export const resetUtilsMocks = () => {
  vi.clearAllMocks();
  mockTx = {
    responseQuotaLink: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
    },
  };
  vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
    cb(mockTx)) as never);

  vi.mocked(validateInputs).mockImplementation(() => {
    return [];
  });
  vi.mocked(evaluateLogic).mockReturnValue(true);

  vi.mocked(mockTx.responseQuotaLink.deleteMany).mockResolvedValue({ count: 0 });
  vi.mocked(mockTx.responseQuotaLink.createMany).mockResolvedValue({ count: 0 });
  vi.mocked(mockTx.responseQuotaLink.updateMany).mockResolvedValue({ count: 0 });
  vi.mocked(mockTx.responseQuotaLink.count).mockResolvedValue(0);
  vi.mocked(mockTx.responseQuotaLink.groupBy).mockResolvedValue([]);
  vi.mocked(updateResponse, { partial: true }).mockResolvedValue({});
  vi.mocked(logger.error).mockImplementation(() => {});
};
