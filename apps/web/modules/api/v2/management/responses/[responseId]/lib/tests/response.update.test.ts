import { anchor, existingResponseRow, responseWorkspaceId, validDisplay } from "./__mocks__/response-setup";
import { response, responseId, responseInput } from "./__mocks__/response.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { getDisplayForResponseValidation } from "@/lib/display/service";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { enqueueReplacedSignatureFileCleanup } from "@/modules/storage/lib/replaced-signature-files";
import { updateResponse } from "../response";

describe("Response Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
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

      expect(result).toEqual({ ok: true, data: response });
    });

    test("update the response and revalidate caches", async () => {
      const responseWithoutSingleUseId = { ...response, singleUseId: null };
      vi.mocked(prisma.response.update).mockResolvedValue(responseWithoutSingleUseId);

      const result = await updateResponse(responseId, anchor, responseInput);
      expect(prisma.response.update).toHaveBeenCalledWith({
        where: { id: responseId },
        data: { ...responseInput, language: "en-US" }, // language canonicalized on write
      });

      expect(result).toEqual({ ok: true, data: responseWithoutSingleUseId });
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
      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "response", issue: "not found" }],
        },
      });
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
      expect(result).toEqual({
        ok: false,
        error: {
          type: "internal_server_error",
          details: [{ field: "response", issue: "Update failed" }],
        },
      });
    });

    // ENG-1923: a caller authorized on this response must not re-point it at another tenant's
    // contact or display. Foreign and nonexistent ids fail identically as a 404 — no oracle.
    test("rejects a contactId that does not belong to the response's workspace (ENG-1923)", async () => {
      vi.mocked(prisma.contact.findUnique).mockResolvedValue(null);

      const result = await updateResponse(responseId, anchor, responseInput);

      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "contactId", issue: "not found" }],
        },
      });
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

      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "displayId", issue: "not found" }],
        },
      });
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

      expect(result).toEqual({
        ok: false,
        error: {
          type: "not_found",
          details: [{ field: "displayId", issue: "not found" }],
        },
      });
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
      expect(missing).toEqual(foreign);
      expect(prisma.response.update).not.toHaveBeenCalled();
    });
  });
});
