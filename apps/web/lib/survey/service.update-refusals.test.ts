import {
  OWN_PRIVATE_SEGMENT,
  draftSurveyWithOwnPrivateSegment,
  mockDirectoryId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError } from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEYS } from "@formbricks/types/segment";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyLanguages,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { updateSurveyInternal } from "./service";

describe("Tests for updateSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  describe("Sad Path", () => {
    // ENG-2305 sibling of the filter-tree gate: on the draft path segment.surveys is just as
    // unvalidated as the filter tree (ZSurveyDraft.segment is an untyped record), so the id-format
    // rule and MAX_SEGMENT_SURVEYS cap must hold unconditionally — BEFORE the ids drive the batched
    // workspace lookup. An over-limit or junk draft must perform no survey queries at all.
    test("rejects an over-cap segment.surveys list on the draft path without any survey lookup", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });

      // Every id is a valid cuid2 — only the cap can reject this list.
      const overCapSurveys = Array.from({ length: MAX_SEGMENT_SURVEYS + 1 }, () => createId());

      await expect(
        updateSurveyInternal(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: "clownsegment000000000001",
              title: "seg",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: updateSurveyInput.workspaceId,
              surveys: overCapSurveys,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findMany).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects a non-id junk string in segment.surveys on the draft path without any survey lookup", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });

      await expect(
        updateSurveyInternal(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: "clownsegment000000000001",
              title: "seg",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: updateSurveyInput.workspaceId,
              surveys: ["not-a-survey-id"],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findMany).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    // Archived surveys are read-only on every write path that flows through updateSurveyInternal
    // (editor save, summary status dropdown, v1/v3 update) — not just the v3 API layer.
    test("rejects updating an archived survey and does not write", async () => {
      vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        archivedAt: new Date(),
      });

      await expect(updateSurveyInternal({ ...updateSurveyInput }, true)).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    describe("default language change", () => {
      const withDefault = (code: string) =>
        mockSurveyLanguages.map((surveyLanguage) => ({
          ...surveyLanguage,
          default: surveyLanguage.language.code === code,
        }));

      test("refuses a default language change when the survey has responses and does not write", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: withDefault("de"), status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.response.count).toHaveBeenCalledWith({ where: { surveyId: mockSurveyOutput.id } });
        // Refused before the transaction, so a targeting edit in the same save is not left committed.
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("compares language ids, so a payload cannot hide a change behind a copied language code", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        // German's id marked as the default, carrying English's code.
        const forged = mockSurveyLanguages.map((surveyLanguage) => ({
          ...surveyLanguage,
          default: surveyLanguage.language.code === "de",
          language: { ...surveyLanguage.language, code: "en" },
        }));

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: forged, status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses a draft payload that lists languages but marks none as the default", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        // Every flag false: the write would clear the stored default.
        const noDefault = mockSurveyLanguages.map((surveyLanguage) => ({
          ...surveyLanguage,
          default: false,
        }));

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: noDefault, status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses in the transaction when the stored default moved after the save read the survey", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        // The payload keeps English, but a concurrent save has made German the stored default.
        mockedPrisma(prisma).surveyLanguage.findFirst.mockResolvedValueOnce({
          languageId: mockSurveyLanguages[1].language.id,
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(1);

        await expect(
          updateSurveyInternal({ ...updateSurveyInput, languages: withDefault("en"), status: "draft" }, true)
        ).rejects.toThrow(InvalidInputError);

        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      // The response check locks the survey row; a v3 targeting write locks the segment, then the survey.
      // The save's own segment write goes first, so the two wait for each other rather than deadlock.
      test("writes its own segment's filters before the default language check locks the survey", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...draftSurveyWithOwnPrivateSegment(),
          type: "app",
        });
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );
        mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({ directoryId: mockDirectoryId });
        // The stored default differs from the payload's, so the check locks the survey row.
        mockedPrisma(prisma).surveyLanguage.findFirst.mockResolvedValueOnce({
          languageId: mockSurveyLanguages[1].language.id,
        });
        vi.mocked(prisma.response.count).mockResolvedValueOnce(0);
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: OWN_PRIVATE_SEGMENT,
            languages: withDefault("en"),
          } as never,
          true
        );

        const queries = vi.mocked(prisma.$queryRaw).mock;
        const surveyLockedAt = queries.calls
          .map((call, index) => [(call[0] as unknown as string[]).join(""), index] as const)
          .filter(([sql]) => sql.includes("FOR UPDATE"))
          .map(([, index]) => queries.invocationCallOrder[index]);
        expect(surveyLockedAt).toHaveLength(1);
        expect(vi.mocked(prisma.segment.updateMany).mock.invocationCallOrder[0]).toBeLessThan(
          surveyLockedAt[0]
        );
      });

      test("does not look at responses when the default language stays the same", async () => {
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);
        vi.mocked(prisma.language.findMany).mockResolvedValueOnce(
          mockSurveyLanguages.map(({ language }) => language)
        );

        await updateSurveyInternal(
          { ...updateSurveyInput, languages: withDefault("en"), status: "draft" },
          true
        );

        expect(prisma.response.count).not.toHaveBeenCalled();
      });
    });

    // ENG-3944: a date question's order locks once the survey has responses, checked inside the save.
    describe("date order lock (ENG-3944)", () => {
      const dateElement = (format: string) => ({
        id: "born",
        type: "date",
        headline: { default: "Born on" },
        required: false,
        format,
      });
      const withElement = (element: unknown) => [{ id: "block1", name: "Block 1", elements: [element] }];
      const stored = {
        ...mockSurveyOutput,
        status: "draft" as const,
        blocks: withElement(dateElement("M-d-y")),
      };
      const incoming = (format: string) =>
        ({ ...updateSurveyInput, status: "draft", blocks: withElement(dateElement(format)) }) as never;

      test("refuses a changed order once the survey has responses, after locking the survey row", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);
        vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({ id: "response-1" });

        await expect(updateSurveyInternal(incoming("y-M-d"))).rejects.toThrow(
          /order of date question "born"/
        );

        const lockQuery = vi
          .mocked(prisma.$queryRaw)
          .mock.calls.find(([sql]) => (sql as unknown as string[]).join("").includes("FOR UPDATE"));
        expect(lockQuery).toBeDefined();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("saves a changed order while the survey has no responses", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);
        vi.mocked(prisma.response.findFirst).mockResolvedValueOnce(null);
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(incoming("y-M-d"));

        expect(prisma.survey.update).toHaveBeenCalled();
      });

      test("does not read responses when no order changes", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(incoming("M-d-y"));

        expect(prisma.response.findFirst).not.toHaveBeenCalled();
      });

      test("compares against the order stored under the lock, not the copy read before the save", async () => {
        // Another save changed the order to y-M-d after this save read the survey; this one sends M-d-y back.
        const storedNow = {
          ...mockSurveyOutput,
          status: "draft" as const,
          blocks: withElement(dateElement("y-M-d")),
        };
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored).mockResolvedValueOnce(storedNow);
        vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({ id: "response-1" });

        await expect(updateSurveyInternal(incoming("M-d-y"))).rejects.toThrow(
          /order of date question "born"/
        );
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });
    });
  });
});
