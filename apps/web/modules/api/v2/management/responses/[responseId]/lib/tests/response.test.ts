import { response, responseId, responseInput, survey } from "./__mocks__/response.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ok } from "@formbricks/types/error-handlers";
import { TSurveyQuota } from "@formbricks/types/quota";
import { getDisplayForResponseValidation } from "@/lib/display/service";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/quotas/lib/evaluation-service";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { enqueueReplacedSignatureFileCleanup } from "@/modules/storage/lib/replaced-signature-files";
import { deleteDisplay } from "../display";
import {
  deleteResponse,
  getResponse,
  getResponseForPipeline,
  updateResponse,
  updateResponseWithQuotaEvaluation,
} from "../response";

// Mock quota object for testing
const mockQuota: TSurveyQuota = {
  id: "quota-id",
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId: "kbr8tnr2q2vgztyrfnqlgfjt",
  name: "Test Quota",
  limit: 100,
  logic: {
    connector: "and",
    conditions: [],
  },
  action: "endSurvey",
  endingCardId: "ending-card-id",
  countPartialSubmissions: false,
};

// ENG-1923 fixtures: the response's own tenant + a display that legitimately belongs to it.
const responseWorkspaceId = "ws_mock_workspace_id";
const existingResponseRow = {
  surveyId: responseInput.surveyId,
  contactId: responseInput.contactId,
  survey: { workspaceId: responseWorkspaceId },
};
// The tenant anchor the PUT route resolves before calling the update.
const anchor = { workspaceId: responseWorkspaceId, surveyId: existingResponseRow.surveyId };
const validDisplay = {
  surveyId: responseInput.surveyId,
  workspaceId: responseWorkspaceId,
  responseId, // linked to this response (self) → allowed on update
  contactId: responseInput.contactId,
};

vi.mock("../display", () => ({
  deleteDisplay: vi.fn(),
}));

vi.mock("@/modules/storage/lib/replaced-signature-files", () => ({
  enqueueReplacedSignatureFileCleanup: vi.fn(),
}));

vi.mock("@/modules/ee/quotas/lib/evaluation-service", () => ({
  evaluateResponseQuotas: vi.fn(),
  loadQuotaEvaluationContext: vi.fn(),
}));

vi.mock("@/modules/survey-invites/lib/link", () => ({ recordSurveyInviteCompletion: vi.fn() }));

vi.mock("@/lib/display/service", () => ({
  getDisplayForResponseValidation: vi.fn(),
}));

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponsesDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn().mockResolvedValue({ done: 0, again: 0, failed: 0 }),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      findUnique: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
    },
    contact: {
      findUnique: vi.fn(),
    },
    display: {
      delete: vi.fn(),
    },
    survey: {
      findUnique: vi.fn(),
    },
  },
}));

describe("Response Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
  });

  describe("getResponse", () => {
    test("return the response when found", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(response);

      const result = await getResponse(responseId);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(response);
      }
      expect(prisma.response.findUnique).toHaveBeenCalledWith({
        where: { id: responseId },
      });
    });

    test("return a not_found error when the response is missing", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(null);

      const result = await getResponse(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        });
      }
    });

    test("return an internal_server_error when prisma throws an error", async () => {
      vi.mocked(prisma.response.findUnique).mockRejectedValue(new Error("DB error"));

      const result = await getResponse(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "response", issue: "DB error" }],
        });
      }
    });
  });

  describe("getResponseForPipeline", () => {
    test("return the response with contact and tags when found", async () => {
      const mockPrismaResponse = {
        id: responseId,
        createdAt: new Date(),
        updatedAt: new Date(),
        surveyId: "kbr8tnr2q2vgztyrfnqlgfjt",
        displayId: "jowdit1qrf04t97jcc0io9di",
        finished: true,
        data: { question1: "answer1" },
        meta: {},
        ttc: {},
        variables: {},
        contactAttributes: { userId: "user123" },
        singleUseId: null,
        language: "en",
        endingId: null,
        contact: {
          id: "olwablfltg9eszoh0nz83w02",
        },
        tags: [
          {
            tag: {
              id: "tag123",
              createdAt: new Date(),
              updatedAt: new Date(),
              name: "important",
              workspaceId: "workspace-id-mock",
            },
          },
        ],
      };

      vi.mocked(prisma.response.findUnique, { partial: true }).mockResolvedValue(mockPrismaResponse);

      const result = await getResponseForPipeline(responseId);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual({
          ...mockPrismaResponse,
          contact: {
            id: "olwablfltg9eszoh0nz83w02",
            userId: "user123",
          },
          tags: [
            {
              id: "tag123",
              createdAt: mockPrismaResponse.tags[0].tag.createdAt,
              updatedAt: mockPrismaResponse.tags[0].tag.updatedAt,
              name: "important",
              workspaceId: "workspace-id-mock",
            },
          ],
        });
      }
      expect(prisma.response.findUnique).toHaveBeenCalledWith({
        where: { id: responseId },
        include: {
          contact: {
            select: {
              id: true,
            },
          },
          tags: {
            select: {
              tag: {
                select: {
                  id: true,
                  createdAt: true,
                  updatedAt: true,
                  name: true,
                  workspaceId: true,
                },
              },
            },
          },
        },
      });
    });

    test("return the response with null contact when contact does not exist", async () => {
      const mockPrismaResponseWithoutContact = {
        id: responseId,
        createdAt: new Date(),
        updatedAt: new Date(),
        surveyId: "kbr8tnr2q2vgztyrfnqlgfjt",
        displayId: "jowdit1qrf04t97jcc0io9di",
        finished: true,
        data: { question1: "answer1" },
        meta: {},
        ttc: {},
        variables: {},
        contactAttributes: null,
        singleUseId: null,
        language: "en",
        endingId: null,
        contact: null,
        tags: [],
      };

      vi.mocked(prisma.response.findUnique, { partial: true }).mockResolvedValue(
        mockPrismaResponseWithoutContact
      );

      const result = await getResponseForPipeline(responseId);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.contact).toBeNull();
        expect(result.data.tags).toEqual([]);
      }
    });

    test("return a not_found error when the response is missing", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(null);

      const result = await getResponseForPipeline(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        });
      }
    });

    test("return an internal_server_error when prisma throws an error", async () => {
      vi.mocked(prisma.response.findUnique).mockRejectedValue(new Error("DB error"));

      const result = await getResponseForPipeline(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "response", issue: "DB error" }],
        });
      }
    });

    test("handle response with contact but no userId in contactAttributes", async () => {
      const mockPrismaResponse = {
        id: responseId,
        createdAt: new Date(),
        updatedAt: new Date(),
        surveyId: "kbr8tnr2q2vgztyrfnqlgfjt",
        displayId: null,
        finished: false,
        data: {},
        meta: {},
        ttc: {},
        variables: {},
        contactAttributes: {},
        singleUseId: null,
        language: "en",
        endingId: null,
        contact: {
          id: "contact-id",
        },
        tags: [],
      };

      vi.mocked(prisma.response.findUnique, { partial: true }).mockResolvedValue(mockPrismaResponse);

      const result = await getResponseForPipeline(responseId);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.contact).toEqual({
          id: "contact-id",
          userId: undefined,
        });
      }
    });
  });

  describe("deleteResponse", () => {
    beforeEach(() => {
      vi.mocked(enqueueResponsesDeletionCleanups).mockResolvedValue({ drainNowIds: ["cln-1"] });
      vi.mocked(prisma.survey.findUnique).mockResolvedValue({
        blocks: survey.blocks,
        questions: survey.questions,
        workspaceId: survey.workspaceId,
        workspace: { organizationId: "org_mock" },
      } as never);
    });

    test("queues file and Hub cleanup in the transaction, deletes the display and drains files", async () => {
      vi.mocked(prisma.response.delete).mockResolvedValue(response);
      vi.mocked(deleteDisplay).mockResolvedValue(ok(true));

      const result = await deleteResponse(responseId);
      expect(prisma.response.delete).toHaveBeenCalledWith({
        where: { id: responseId },
      });
      expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ responseId }, prisma);
      expect(enqueueResponsesDeletionCleanups).toHaveBeenCalledWith(prisma, {
        organizationId: "org_mock",
        workspaceId: survey.workspaceId,
        surveys: [{ surveyId: response.surveyId, responseIds: [responseId], fileUrls: [] }],
      });
      expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
      expect(deleteDisplay).toHaveBeenCalledWith(response.displayId);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(response);
      }
    });

    test("stops the delete when email copy erasure cannot be requested", async () => {
      vi.mocked(prisma.response.delete).mockResolvedValue(response);
      vi.mocked(requestEmailAuditErasureRequired).mockRejectedValueOnce(new Error("audit unavailable"));

      const result = await deleteResponse(responseId);

      expect(result.ok).toBe(false);
      expect(prisma.response.delete).toHaveBeenCalledOnce();
      expect(enqueueResponsesDeletionCleanups).not.toHaveBeenCalled();
      expect(deleteDisplay).not.toHaveBeenCalled();
    });

    test("return an error if deleteDisplay fails", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(response);
      vi.mocked(prisma.response.delete).mockResolvedValue(response);
      vi.mocked(deleteDisplay).mockResolvedValue({
        ok: false,
        error: { type: "internal_server_error", details: [{ field: "display", issue: "delete failed" }] },
      });

      const result = await deleteResponse(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "display", issue: "delete failed" }],
        });
      }
    });

    test("keeps the not_found error when the survey row is gone, without queueing cleanup", async () => {
      vi.mocked(prisma.response.delete).mockResolvedValue(response);
      vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);
      vi.mocked(deleteDisplay).mockResolvedValue(ok(true));

      const result = await deleteResponse(responseId);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "survey", issue: "not found" }],
        });
      }
      expect(prisma.response.delete).toHaveBeenCalledWith({ where: { id: responseId } });
      expect(deleteDisplay).toHaveBeenCalledWith(response.displayId);
      expect(enqueueResponsesDeletionCleanups).not.toHaveBeenCalled();
      expect(drainDeletionCleanups).not.toHaveBeenCalled();
    });

    test("catch exceptions and return an internal_server_error", async () => {
      vi.mocked(prisma.response.delete).mockRejectedValue(new Error("Unexpected error"));
      const result = await deleteResponse(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "response", issue: "Unexpected error" }],
        });
      }
    });

    test("handle prisma client error code P2025", async () => {
      vi.mocked(prisma.response.delete).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Response not found", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "1.0.0",
          meta: {
            cause: "Response not found",
          },
        })
      );

      const result = await deleteResponse(responseId);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        });
      }
    });
  });

  describe("updateResponse", () => {
    // ENG-1923: updateResponse now validates the caller-supplied contactId/displayId against the
    // response's own tenant before writing. Default these lookups to the happy path; reject tests
    // override them.
    beforeEach(() => {
      vi.mocked(prisma.response.findUnique, { partial: true }).mockResolvedValue(existingResponseRow);
      vi.mocked(prisma.contact.findUnique).mockResolvedValue({ id: responseInput.contactId } as Awaited<
        ReturnType<typeof prisma.contact.findUnique>
      >);
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue(validDisplay);
    });

    describe("replaced Signature images (ENG-6810)", () => {
      const storedRow = { ...existingResponseRow, data: { sig: "/storage/ws/private/old.png" } };

      test("queues the cleanup after the write, from the stored data to the written data", async () => {
        vi.mocked(prisma.response.findUnique, { partial: true }).mockResolvedValue(storedRow);
        vi.mocked(prisma.response.update).mockResolvedValue(response);

        await updateResponse(responseId, anchor, responseInput);

        expect(enqueueReplacedSignatureFileCleanup).toHaveBeenCalledExactlyOnceWith(
          prisma,
          { surveyId: storedRow.surveyId, previousData: storedRow.data, nextData: response.data },
          { bestEffort: true }
        );
        expect(vi.mocked(prisma.response.update).mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(enqueueReplacedSignatureFileCleanup).mock.invocationCallOrder[0]
        );
      });

      test("queues nothing when the update fails", async () => {
        vi.mocked(prisma.response.findUnique, { partial: true }).mockResolvedValue(storedRow);
        vi.mocked(prisma.response.update).mockRejectedValue(new Error("write failed"));

        const result = await updateResponse(responseId, anchor, responseInput);

        expect(result.ok).toBe(false);
        expect(enqueueReplacedSignatureFileCleanup).not.toHaveBeenCalled();
      });

      test("reads and queues nothing for a write that carries no data", async () => {
        vi.mocked(prisma.response.update).mockResolvedValue(response);
        const { data: _data, ...withoutData } = responseInput;
        vi.mocked(prisma.response.findUnique).mockClear();

        await updateResponse(responseId, anchor, {
          ...withoutData,
          contactId: null,
          displayId: null,
        } as unknown as Parameters<typeof updateResponse>[2]);

        expect(prisma.response.findUnique).not.toHaveBeenCalled();
        expect(enqueueReplacedSignatureFileCleanup).not.toHaveBeenCalled();
      });
    });

    test("update the response and revalidate caches including singleUseId", async () => {
      vi.mocked(prisma.response.update).mockResolvedValue(response);

      const result = await updateResponse(responseId, anchor, responseInput);
      expect(prisma.response.update).toHaveBeenCalledWith({
        where: { id: responseId },
        data: { ...responseInput, language: "en-US" }, // language canonicalized on write
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(response);
      }
    });

    test("update the response and revalidate caches", async () => {
      const responseWithoutSingleUseId = { ...response, singleUseId: null };
      vi.mocked(prisma.response.update).mockResolvedValue(responseWithoutSingleUseId);

      const result = await updateResponse(responseId, anchor, responseInput);
      expect(prisma.response.update).toHaveBeenCalledWith({
        where: { id: responseId },
        data: { ...responseInput, language: "en-US" }, // language canonicalized on write
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(responseWithoutSingleUseId);
      }
    });

    test("return a not_found error when the response is not found", async () => {
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Response not found", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "1.0.0",
          meta: {
            cause: "Response not found",
          },
        })
      );

      const result = await updateResponse(responseId, anchor, responseInput);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        });
      }
    });

    // ENG-2241: the PUT route has already resolved the response's workspace and survey, so the link
    // checks run against that anchor and never re-read the response row for it (it used to be the third
    // read of the same row in one request). The only response read left is the stored data for the
    // replaced-signature cleanup.
    test("validates the links against the caller's anchor without reading the response row for it", async () => {
      vi.mocked(prisma.response.update).mockResolvedValue(response);

      const result = await updateResponse(responseId, anchor, responseInput);

      expect(result.ok).toBe(true);
      expect(prisma.response.findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { id: responseId },
        select: { surveyId: true, data: true },
      });
      expect(prisma.contact.findUnique).toHaveBeenCalledWith({
        where: { id: responseInput.contactId, workspaceId: anchor.workspaceId },
        select: { id: true },
      });
      expect(getDisplayForResponseValidation).toHaveBeenCalledWith(responseInput.displayId, prisma);
      expect(prisma.response.update).toHaveBeenCalledTimes(1);
    });

    test("skips the link lookups when neither contactId nor displayId is set", async () => {
      const inputWithoutLinks = { ...responseInput, contactId: null, displayId: null };
      vi.mocked(prisma.response.update).mockResolvedValue(response);

      const result = await updateResponse(responseId, anchor, inputWithoutLinks);

      expect(result.ok).toBe(true);
      expect(prisma.contact.findUnique).not.toHaveBeenCalled();
      expect(getDisplayForResponseValidation).not.toHaveBeenCalled();
      expect(prisma.response.update).toHaveBeenCalledTimes(1);
    });

    test("rejects a displayId of another survey in the same workspace", async () => {
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue({
        ...validDisplay,
        surveyId: "clqkr8dlv000308jybb08evgs",
      });

      const result = await updateResponse(responseId, anchor, responseInput);

      expect(result).toEqual({
        ok: false,
        error: { type: "not_found", details: [{ field: "displayId", issue: "not found" }] },
      });
      expect(prisma.response.update).not.toHaveBeenCalled();
    });

    test("return an error when prisma.response.update throws", async () => {
      vi.mocked(prisma.response.update).mockRejectedValue(new Error("Update failed"));
      const result = await updateResponse(responseId, anchor, responseInput);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "response", issue: "Update failed" }],
        });
      }
    });

    // ENG-1923: a caller authorized on this response must not re-point it at another tenant's
    // contact or display. Foreign and nonexistent ids fail identically as a 404 — no oracle.
    test("rejects a contactId that does not belong to the response's workspace (ENG-1923)", async () => {
      vi.mocked(prisma.contact.findUnique).mockResolvedValue(null);

      const result = await updateResponse(responseId, anchor, responseInput);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "contactId", issue: "not found" }],
        });
      }
      // The lookup itself must be workspace-scoped: asserting only the rejection would still pass
      // if the `workspaceId` filter were dropped, since the mock returns null either way.
      expect(prisma.contact.findUnique).toHaveBeenCalledWith({
        where: { id: responseInput.contactId, workspaceId: responseWorkspaceId },
        select: { id: true },
      });
      expect(prisma.response.update).not.toHaveBeenCalled();
    });

    test("rejects a displayId from another workspace (ENG-1923)", async () => {
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue({
        ...validDisplay,
        workspaceId: "another-workspace",
      });

      const result = await updateResponse(responseId, anchor, responseInput);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "displayId", issue: "not found" }],
        });
      }
      expect(prisma.response.update).not.toHaveBeenCalled();
    });

    // ENG-1923: the tenant guard must not reject legitimate same-tenant edits. contactId and
    // displayId are required-nullable in ZResponseUpdateSchema, so every PUT carries both — clearing
    // the contact while keeping the response's own display is an ordinary update, even though that
    // display still records the previous contact. Tenant isolation comes from workspace + survey +
    // self-link; a display↔contact match rule would 404 this case, reported against the wrong field.
    test("allows clearing contactId while keeping the response's own displayId (ENG-1923)", async () => {
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue({
        ...validDisplay,
        contactId: responseInput.contactId, // display still points at the contact being unlinked
      });
      vi.mocked(prisma.response.update).mockResolvedValue(response);

      const result = await updateResponse(responseId, anchor, { ...responseInput, contactId: null });

      expect(result.ok).toBe(true);
      // No contact lookup is needed when the caller is clearing the link.
      expect(prisma.contact.findUnique).not.toHaveBeenCalled();
      expect(prisma.response.update).toHaveBeenCalledTimes(1);
    });

    test("rejects a displayId already linked to a different response (ENG-1923)", async () => {
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue({
        ...validDisplay,
        responseId: "some-other-response",
      });

      const result = await updateResponse(responseId, anchor, responseInput);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "displayId", issue: "not found" }],
        });
      }
      expect(prisma.response.update).not.toHaveBeenCalled();
    });

    // ENG-1923: the anti-enumeration property itself. A display that exists but belongs to another
    // tenant and one that does not exist at all must be reported identically, or the endpoint
    // becomes a cross-tenant existence oracle. Asserting each rejection separately would not catch
    // a later change that made one of them more specific.
    test("reports a foreign and a nonexistent displayId identically (ENG-1923)", async () => {
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue({
        ...validDisplay,
        workspaceId: "another-workspace",
      });
      const foreign = await updateResponse(responseId, anchor, responseInput);

      vi.mocked(getDisplayForResponseValidation).mockResolvedValue(null);
      const missing = await updateResponse(responseId, anchor, responseInput);

      expect(foreign.ok).toBe(false);
      expect(missing.ok).toBe(false);
      if (!foreign.ok && !missing.ok) {
        expect(missing.error).toEqual(foreign.error);
      }
      expect(prisma.response.update).not.toHaveBeenCalled();
    });
  });

  describe("updateResponseWithQuotaEvaluation", () => {
    type MockTx = {
      response: {
        findUnique: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
      };
      contact: {
        findUnique: ReturnType<typeof vi.fn>;
      };
    };
    let mockTx: MockTx;
    const quotaContext = { quotas: [], survey: { id: "survey-id" } } as unknown as Awaited<
      ReturnType<typeof loadQuotaEvaluationContext>
    >;

    beforeEach(() => {
      vi.clearAllMocks();

      mockTx = {
        response: {
          // The stored data read for the replaced-signature cleanup (the tenant anchor comes from the caller).
          findUnique: vi.fn().mockResolvedValue(existingResponseRow),
          update: vi.fn(),
        },
        contact: {
          findUnique: vi.fn().mockResolvedValue({ id: responseInput.contactId }),
        },
      };
      vi.mocked(getDisplayForResponseValidation).mockResolvedValue(validDisplay);
      vi.mocked(loadQuotaEvaluationContext).mockResolvedValue(quotaContext);

      vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
        cb(mockTx)) as never);
    });

    test("reads the quota definitions before opening the transaction, not inside it (ENG-3285)", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({ shouldEndSurvey: false });

      await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(loadQuotaEvaluationContext).toHaveBeenCalledWith(response.surveyId);
      expect(vi.mocked(loadQuotaEvaluationContext).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.$transaction).mock.invocationCallOrder[0]
      );
    });

    test("update response and continue when quota evaluation says not to end survey", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: false,
        quotaFull: null,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(mockTx.response.update).toHaveBeenCalledWith({
        where: { id: responseId },
        data: { ...responseInput, language: "en-US" }, // language canonicalized on write
      });
      expect(evaluateResponseQuotas).toHaveBeenCalledWith({
        surveyId: response.surveyId,
        responseId: response.id,
        data: response.data,
        variables: response.variables,
        language: response.language,
        responseFinished: response.finished,
        // The row just written, so `reserved` quota operands resolve (ENG-1840).
        response,
        tx: mockTx,
        quotaContext,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(response);
      }
    });

    test("handle quota evaluation with default language when response.language is null", async () => {
      const responseWithoutLanguage = { ...response, language: null };
      vi.mocked(mockTx.response.update).mockResolvedValue(responseWithoutLanguage);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: false,
        quotaFull: null,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(evaluateResponseQuotas).toHaveBeenCalledWith({
        surveyId: responseWithoutLanguage.surveyId,
        responseId: responseWithoutLanguage.id,
        data: responseWithoutLanguage.data,
        variables: responseWithoutLanguage.variables,
        language: "default",
        responseFinished: responseWithoutLanguage.finished,
        // The row just written, so `reserved` quota operands resolve (ENG-1840).
        response: responseWithoutLanguage,
        tx: mockTx,
        quotaContext,
      });
      expect(result.ok).toBe(true);
    });

    test("end survey and return refreshed response when quota is full and refreshedResponse exists", async () => {
      const refreshedResponse = { ...response, finished: true, endingId: "new-ending-id" };
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: true,
        quotaFull: mockQuota,
        refreshedResponse: refreshedResponse,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(refreshedResponse);
      }
    });

    test("end survey and set finished=true with endingCardId when quota is full but no refreshedResponse", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: true,
        quotaFull: mockQuota,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual({
          ...response,
          finished: true,
          endingId: "ending-card-id",
        });
      }
    });

    test("end survey and set finished=true when quota is full with no quotaFull object", async () => {
      vi.mocked(mockTx.response.update).mockResolvedValue(response);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({
        shouldEndSurvey: true,
        quotaFull: null,
        refreshedResponse: null,
      });

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual({
          ...response,
          finished: true,
        });
      }
    });

    test("propagate error when updateResponse fails", async () => {
      vi.mocked(mockTx.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Response not found", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "1.0.0",
          meta: {
            cause: "Response not found",
          },
        })
      );

      const result = await updateResponseWithQuotaEvaluation(responseId, anchor, responseInput);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        });
      }
      expect(evaluateResponseQuotas).not.toHaveBeenCalled();
    });
  });
});
