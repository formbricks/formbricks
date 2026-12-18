import {
  cutoff,
  mockDeletedSurveyLink,
  mockTransaction,
  organizationId,
  workspaceId,
} from "./__mocks__/delete-survey-setup";
import { surveyId } from "./__mocks__/surveys-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueSurveyDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import {
  SurveyLinkedCreativesError,
  findLinkedCreatives,
  unlinkSurveyCreatives,
} from "@/modules/ee/creatives/lib/linked-creatives";
import {
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyDeleting,
  markSurveyPurging,
} from "@/modules/survey/archive/lib/purge-survey-data";
import { deleteSurvey } from "./surveys";

describe("deleteSurvey", () => {
  describe("creatives that open the survey", () => {
    const linked = [
      { id: "clcr1234567890123456789012", name: "Feedback tab" },
      { id: "clcr1234567890123456789013", name: "Promo banner" },
    ];

    test("refuses while linked creatives open it, before anything is deleted", async () => {
      vi.mocked(markSurveyDeleting).mockRejectedValue(new SurveyLinkedCreativesError("delete", linked));

      const refusal = await deleteSurvey(surveyId).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
      expect(refusal).toMatchObject({ statusCode: 409, blockedChange: "delete", creatives: linked });
      expect(deleteSurveyRowsInBatches).not.toHaveBeenCalled();
      expect(deleteSurveyInvitesInBatches).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    test("the mark's guard refuses on the client it is given while linked creatives open the survey", async () => {
      mockTransaction();
      await deleteSurvey(surveyId);
      const refuse = vi.mocked(markSurveyDeleting).mock.calls[0][1];
      const client = { creative: {} } as never;

      vi.mocked(findLinkedCreatives).mockResolvedValue(linked);
      await expect(refuse(client, { surveyId, workspaceId })).rejects.toMatchObject({
        statusCode: 409,
        blockedChange: "delete",
        creatives: linked,
      });
      expect(findLinkedCreatives).toHaveBeenCalledWith(client, { surveyId, workspaceId });

      vi.mocked(findLinkedCreatives).mockResolvedValue([]);
      await expect(refuse(client, { surveyId, workspaceId })).resolves.toBeUndefined();
    });

    test("unlinks the creatives still pointing at it before the delete and hands them over once it commits", async () => {
      const callOrder: string[] = [];
      const tx = mockTransaction();
      vi.mocked(unlinkSurveyCreatives).mockImplementation(() => {
        callOrder.push("unlink");
        return Promise.resolve([linked[0]]);
      });
      tx.survey.delete.mockImplementation(() => {
        callOrder.push("delete");
        return Promise.resolve(mockDeletedSurveyLink);
      });
      const onCreativesUnlinked = vi.fn(() => {
        callOrder.push("unlinked");
        return Promise.resolve();
      });

      await deleteSurvey(surveyId, { onCreativesUnlinked });

      // Only archived ones can be left: the mark refused linked creatives, and nothing links a marked survey.
      expect(unlinkSurveyCreatives).toHaveBeenCalledWith(tx, { surveyId, workspaceId, include: "all" });
      expect(onCreativesUnlinked).toHaveBeenCalledWith([linked[0]], { organizationId });
      expect(callOrder).toEqual(["unlink", "delete", "unlinked"]);
    });

    test("tells nobody when it unlinked nothing, and a failing report doesn't undo the delete", async () => {
      mockTransaction();
      const onCreativesUnlinked = vi.fn();

      await deleteSurvey(surveyId, { onCreativesUnlinked });
      expect(onCreativesUnlinked).not.toHaveBeenCalled();

      vi.mocked(unlinkSurveyCreatives).mockResolvedValue([linked[0]]);
      onCreativesUnlinked.mockRejectedValue(new Error("audit down"));
      await expect(deleteSurvey(surveyId, { onCreativesUnlinked })).resolves.toEqual(mockDeletedSurveyLink);
      expect(logger.error).toHaveBeenCalled();
    });

    test("the archive purge unlinks every creative instead of refusing", async () => {
      const tx = mockTransaction();
      vi.mocked(findLinkedCreatives).mockResolvedValue(linked);
      vi.mocked(unlinkSurveyCreatives).mockResolvedValue(linked);
      const onCreativesUnlinked = vi.fn();

      await deleteSurvey(surveyId, { purgeCutoff: cutoff, onCreativesUnlinked });

      expect(unlinkSurveyCreatives).toHaveBeenCalledWith(tx, { surveyId, workspaceId, include: "all" });
      expect(findLinkedCreatives).not.toHaveBeenCalled();
      expect(tx.survey.delete).toHaveBeenCalled();
      expect(onCreativesUnlinked).toHaveBeenCalledWith(linked, { organizationId });
    });
  });

  describe("the archive purge", () => {
    test("marks the survey, deletes its rows in batches, then deletes it guarded on the mark", async () => {
      const callOrder: string[] = [];
      vi.mocked(markSurveyPurging).mockImplementation(() => {
        callOrder.push("mark");
        return Promise.resolve();
      });
      vi.mocked(deleteSurveyRowsInBatches).mockImplementation(() => {
        callOrder.push("batches");
        return Promise.resolve({ responses: 0, displays: 0 });
      });
      vi.mocked(deleteSurveyInvitesInBatches).mockImplementation(() => {
        callOrder.push("invites");
        return Promise.resolve(0);
      });
      const tx = mockTransaction();
      tx.survey.delete.mockImplementation(() => {
        callOrder.push("delete");
        return Promise.resolve(mockDeletedSurveyLink);
      });

      await expect(deleteSurvey(surveyId, { purgeCutoff: cutoff })).resolves.toEqual(mockDeletedSurveyLink);

      expect(markSurveyPurging).toHaveBeenCalledWith(surveyId, cutoff);
      expect(markSurveyDeleting).not.toHaveBeenCalled();
      expect(deleteSurveyRowsInBatches).toHaveBeenCalledWith(surveyId);
      expect(callOrder).toEqual(["mark", "batches", "invites", "delete"]);
      expect(tx.survey.findFirst).toHaveBeenCalledWith({
        where: { id: surveyId, purgingAt: { not: null } },
        select: { id: true },
      });
    });

    test("skips a survey it can't mark, deleting nothing", async () => {
      vi.mocked(markSurveyPurging).mockRejectedValue(new ResourceNotFoundError("Survey", surveyId));

      await expect(deleteSurvey(surveyId, { purgeCutoff: cutoff })).rejects.toThrow(ResourceNotFoundError);
      expect(deleteSurveyRowsInBatches).not.toHaveBeenCalled();
      expect(deleteSurveyInvitesInBatches).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    test("leaves a survey whose mark is gone under the lock, queueing nothing", async () => {
      const tx = mockTransaction({ marked: false });

      await expect(deleteSurvey(surveyId, { purgeCutoff: cutoff })).rejects.toThrow(ResourceNotFoundError);
      expect(enqueueSurveyDeletionCleanups).not.toHaveBeenCalled();
      expect(tx.survey.delete).not.toHaveBeenCalled();
      expect(drainDeletionCleanups).not.toHaveBeenCalled();
    });

    test("a manual delete of a survey that doesn't exist deletes nothing", async () => {
      vi.mocked(markSurveyDeleting).mockRejectedValue(new ResourceNotFoundError("Survey", surveyId));

      await expect(deleteSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
      expect(deleteSurveyRowsInBatches).not.toHaveBeenCalled();
      expect(deleteSurveyInvitesInBatches).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
