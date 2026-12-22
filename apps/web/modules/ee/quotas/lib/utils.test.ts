import {
  type MockTx,
  asTx,
  mockEndingCardId,
  mockQuota,
  mockQuota2,
  mockQuotaId,
  mockResponseId,
  mockSurveyId,
} from "./__mocks__/utils-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { updateResponse } from "@/lib/response/service";
import { evaluateLogic } from "@/lib/surveyLogic/utils";
import { validateInputs } from "@/lib/utils/validate";
import { evaluateQuotas, upsertResponseQuotaLinks } from "./utils";

let mockTx: MockTx;

describe("Quota Utils", () => {
  const mockSurvey: TJsWorkspaceStateSurvey = {
    id: mockSurveyId,
    name: "Test Survey",
    type: "link",
    status: "inProgress",
    welcomeCard: {
      enabled: false,
      headline: { default: "Welcome!" },
      buttonLabel: { default: "Next" },
      timeToFinish: false,
      showResponseCount: false,
    },
    questions: [
      {
        id: "q1",
        type: TSurveyQuestionTypeEnum.OpenText,
        headline: { default: "What's your age?" },
        required: true,
        charLimit: {},
        inputType: "number",
        longAnswer: false,
        buttonLabel: { default: "Next" },
        placeholder: { default: "Enter age" },
      },
    ],
    endings: [
      {
        id: mockEndingCardId,
        type: "endScreen",
        headline: { default: "Thank you!" },
        subheader: { default: "Survey completed" },
        buttonLink: "https://example.com",
        buttonLabel: { default: "Done" },
      },
    ],
    hiddenFields: { enabled: true, fieldIds: [] },
    variables: [],
    displayOption: "displayOnce",
    recontactDays: null,
    displayLimit: null,
    autoClose: null,
    delay: 0,
    displayPercentage: null,
    isBackButtonHidden: false,
    isAutoProgressingEnabled: false,
    workspaceOverwrites: null,
    styling: null,
    showLanguageSwitch: null,
    languages: [],
    triggers: [],
    segment: null,
    recaptcha: null,
    blocks: [],
  };

  const mockResponseData: TResponseData = {
    q1: "22",
  };

  const mockVariablesData: TResponseVariables = {};

  beforeEach(() => {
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
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("evaluateQuotas", () => {
    test("should evaluate quotas and return passed and failed quotas", () => {
      vi.mocked(evaluateLogic).mockReturnValueOnce(true).mockReturnValueOnce(false);

      const result = evaluateQuotas(
        mockSurvey,
        mockResponseData,
        mockVariablesData,
        [mockQuota, mockQuota2],
        "default"
      );

      expect(result.passedQuotas).toEqual([mockQuota]);
      expect(result.failedQuotas).toEqual([mockQuota2]);
      expect(evaluateLogic).toHaveBeenCalledTimes(2);
      expect(evaluateLogic).toHaveBeenCalledWith(
        mockSurvey,
        mockResponseData,
        mockVariablesData,
        {
          id: mockQuota.id,
          ...mockQuota.logic,
        },
        "default",
        {}
      );
    });

    test("forwards reserved-field values so a quota condition on them can resolve", () => {
      // Without this argument a `reserved` operand in a quota reads as unset and the quota silently
      // never matches — the gap that left `buildServerEmbeddedValues` with no production caller.
      vi.mocked(evaluateLogic).mockReturnValue(true);
      const embeddedValues = { country: "DE", finished: "true" };

      evaluateQuotas(mockSurvey, mockResponseData, mockVariablesData, [mockQuota], "default", embeddedValues);

      expect(evaluateLogic).toHaveBeenCalledWith(
        mockSurvey,
        mockResponseData,
        mockVariablesData,
        { id: mockQuota.id, ...mockQuota.logic },
        "default",
        embeddedValues
      );
    });

    test.each([
      ["and", true],
      ["or", false],
    ] as const)("a quota with no conditions and connector %s passes: %s, as before", (connector, passes) => {
      const quota = { ...mockQuota, logic: { connector, conditions: [] } };

      const result = evaluateQuotas(mockSurvey, mockResponseData, mockVariablesData, [quota], "default");

      expect(result.passedQuotas).toEqual(passes ? [quota] : []);
      expect(result.failedQuotas).toEqual(passes ? [] : [quota]);
      expect(evaluateLogic).not.toHaveBeenCalled();
    });

    test("should handle empty quotas array", () => {
      const result = evaluateQuotas(mockSurvey, mockResponseData, mockVariablesData, [], "en");

      expect(result.passedQuotas).toEqual([]);
      expect(result.failedQuotas).toEqual([]);
      expect(evaluateLogic).not.toHaveBeenCalled();
    });

    test("should handle all quotas passing", () => {
      vi.mocked(evaluateLogic).mockReturnValue(true);

      const result = evaluateQuotas(mockSurvey, mockResponseData, mockVariablesData, [mockQuota, mockQuota2]);

      expect(result.passedQuotas).toEqual([mockQuota, mockQuota2]);
      expect(result.failedQuotas).toEqual([]);
    });

    test("should handle all quotas failing", () => {
      vi.mocked(evaluateLogic).mockReturnValue(false);

      const result = evaluateQuotas(mockSurvey, mockResponseData, mockVariablesData, [mockQuota, mockQuota2]);

      expect(result.passedQuotas).toEqual([]);
      expect(result.failedQuotas).toEqual([mockQuota, mockQuota2]);
    });

    test("should use default language when not provided", () => {
      vi.mocked(evaluateLogic).mockReturnValue(true);

      evaluateQuotas(mockSurvey, mockResponseData, mockVariablesData, [mockQuota]);

      expect(evaluateLogic).toHaveBeenCalledWith(
        mockSurvey,
        mockResponseData,
        mockVariablesData,
        {
          id: mockQuota.id,
          ...mockQuota.logic,
        },
        "default",
        {}
      );
    });
  });

  describe("upsertResponseQuotaLinks", () => {
    test("should delete, create, and update quota links successfully within transaction", async () => {
      const fullQuotas = [mockQuota];
      const otherQuotas = [mockQuota2];
      const failedQuotas = [{ ...mockQuota, id: "failed123" }];

      await upsertResponseQuotaLinks(mockResponseId, fullQuotas, otherQuotas, failedQuotas, asTx(mockTx));

      // Verify transaction was called
      expect(mockTx.responseQuotaLink.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockTx.responseQuotaLink.createMany).toHaveBeenCalledTimes(2);
      expect(mockTx.responseQuotaLink.updateMany).toHaveBeenCalledTimes(1);
    });

    test("should handle empty quota arrays within transaction", async () => {
      await upsertResponseQuotaLinks(mockResponseId, [], [], [], asTx(mockTx));

      // deleteMany always runs; create/update are skipped when arrays are empty
      expect(mockTx.responseQuotaLink.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockTx.responseQuotaLink.createMany).not.toHaveBeenCalled();
      expect(mockTx.responseQuotaLink.updateMany).not.toHaveBeenCalled();
    });

    test("should execute correct operations within transaction", async () => {
      const fullQuotas = [mockQuota];
      const otherQuotas = [mockQuota2];
      const failedQuotas = [{ ...mockQuota, id: "failed123" }];

      await upsertResponseQuotaLinks(mockResponseId, fullQuotas, otherQuotas, failedQuotas, asTx(mockTx));

      // Verify correct operations were called within transaction
      expect(mockTx.responseQuotaLink.deleteMany).toHaveBeenCalledWith({
        where: {
          responseId: mockResponseId,
          quotaId: { in: ["failed123"] },
        },
      });

      expect(mockTx.responseQuotaLink.createMany).toHaveBeenCalledWith({
        data: [
          {
            responseId: mockResponseId,
            quotaId: mockQuotaId,
            status: "screenedOut",
          },
        ],
        skipDuplicates: true,
      });

      expect(mockTx.responseQuotaLink.updateMany).toHaveBeenCalledWith({
        where: {
          responseId: mockResponseId,
          quotaId: { in: [mockQuotaId] },
          status: { not: "screenedOut" },
        },
        data: {
          status: "screenedOut",
        },
      });

      expect(mockTx.responseQuotaLink.createMany).toHaveBeenCalledWith({
        data: [
          {
            responseId: mockResponseId,
            quotaId: "quota456",
            status: "screenedIn",
          },
        ],
        skipDuplicates: true,
      });
    });
  });
});
