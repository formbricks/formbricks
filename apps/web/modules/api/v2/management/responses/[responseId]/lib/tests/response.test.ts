import "./__mocks__/response-setup";
import { response, responseId, survey } from "./__mocks__/response.mock";
import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ok } from "@formbricks/types/error-handlers";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteDisplay } from "../display";
import { deleteResponse, getResponse, getResponseForPipeline } from "../response";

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
      expect(result).toEqual({ ok: true, data: response });
      expect(prisma.response.findUnique).toHaveBeenCalledWith({
        where: { id: responseId },
      });
    });

    test("return a not_found error when the response is missing", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(null);

      const result = await getResponse(responseId);
      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        },
      });
    });

    test("return an internal_server_error when prisma throws an error", async () => {
      vi.mocked(prisma.response.findUnique).mockRejectedValue(new Error("DB error"));

      const result = await getResponse(responseId);
      expect(result).toEqual({
        ok: false,
        error: {
          type: "internal_server_error",
          details: [{ field: "response", issue: "DB error" }],
        },
      });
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
      expect(result).toEqual({
        ok: true,
        data: {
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
        },
      });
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
      assert.isTrue(result.ok);
      expect(result.data.contact).toBeNull();
      expect(result.data.tags).toEqual([]);
    });

    test("return a not_found error when the response is missing", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(null);

      const result = await getResponseForPipeline(responseId);
      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        },
      });
    });

    test("return an internal_server_error when prisma throws an error", async () => {
      vi.mocked(prisma.response.findUnique).mockRejectedValue(new Error("DB error"));

      const result = await getResponseForPipeline(responseId);
      expect(result).toEqual({
        ok: false,
        error: {
          type: "internal_server_error",
          details: [{ field: "response", issue: "DB error" }],
        },
      });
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
      assert.isTrue(result.ok);
      expect(result.data.contact).toEqual({
        id: "contact-id",
        userId: undefined,
      });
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
      expect(result).toEqual({ ok: true, data: response });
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
      expect(result).toEqual({
        ok: false,
        error: {
          type: "internal_server_error",
          details: [{ field: "display", issue: "delete failed" }],
        },
      });
    });

    test("keeps the not_found error when the survey row is gone, without queueing cleanup", async () => {
      vi.mocked(prisma.response.delete).mockResolvedValue(response);
      vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);
      vi.mocked(deleteDisplay).mockResolvedValue(ok(true));

      const result = await deleteResponse(responseId);

      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "survey", issue: "not found" }],
        },
      });
      expect(prisma.response.delete).toHaveBeenCalledWith({ where: { id: responseId } });
      expect(deleteDisplay).toHaveBeenCalledWith(response.displayId);
      expect(enqueueResponsesDeletionCleanups).not.toHaveBeenCalled();
      expect(drainDeletionCleanups).not.toHaveBeenCalled();
    });

    test("catch exceptions and return an internal_server_error", async () => {
      vi.mocked(prisma.response.delete).mockRejectedValue(new Error("Unexpected error"));
      const result = await deleteResponse(responseId);
      expect(result).toEqual({
        ok: false,
        error: {
          type: "internal_server_error",
          details: [{ field: "response", issue: "Unexpected error" }],
        },
      });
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
      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        },
      });
    });
  });
});
