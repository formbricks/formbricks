import {
  fileUploadElementIds,
  firstUrl,
  otherSurveyId,
  resetUtilsMocks,
  scopedUrl,
  secondUrl,
  surveyId,
} from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TResponseData } from "@formbricks/types/responses";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyQuestion } from "@formbricks/types/surveys/types";
import {
  collectResponseFileUrls,
  resolveStorageUrl,
  validateClientFileUploads,
} from "@/modules/storage/utils";

describe("storage utils", () => {
  beforeEach(resetUtilsMocks);

  describe("collectResponseFileUrls", () => {
    describe("refusal log", () => {
      const spyOnWarn = () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
        onTestFinished(() => warnSpy.mockRestore());
        return warnSpy;
      };

      // The count is the only trace a planted URL leaves once the binding refuses it. Only a private key
      // naming another survey or element counts, and the URLs themselves stay out of the log.
      test("should log once how many URLs were refused for naming another survey or element, without the URLs", () => {
        const warnSpy = spyOnWarn();

        collectResponseFileUrls(
          {
            upload: [
              scopedUrl(otherSurveyId, "a.png"),
              scopedUrl(otherSurveyId, "p.png", "public"),
              scopedUrl(surveyId, "c.png"),
              firstUrl,
            ],
            "removed-upload": [scopedUrl("survey-3", "b.png"), secondUrl, "not a url"],
          },
          fileUploadElementIds,
          surveyId
        );

        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
          { surveyId, refusedCount: 3 },
          "Refusing response files filed under another survey or element"
        );
      });

      test("should not log for a multi-select answer of plain labels", () => {
        const warnSpy = spyOnWarn();

        collectResponseFileUrls(
          { choices: ["Option A", "Option B", "Other"], upload: [firstUrl] },
          fileUploadElementIds,
          surveyId
        );

        expect(warnSpy).not.toHaveBeenCalled();
      });
    });
  });

  describe("validateClientFileUploads", () => {
    const workspaceId = "clxworkspace123";
    const uploadSurveyId = "clxsurvey123";
    const elementId = "file_element";
    const blocks = [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: elementId,
            type: "fileUpload" as const,
            allowedFileExtensions: ["pdf"],
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    test("should accept scoped private storage URLs for the matching survey and element", () => {
      const responseData = {
        [elementId]: [
          `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
        ],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(true);
    });

    test("should reject unscoped legacy storage URLs for new client submissions", () => {
      const responseData = {
        [elementId]: [`/storage/${workspaceId}/private/report--fid--abc.pdf`],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("should reject scoped URLs for a different workspace (cross-tenant, ENG-1981)", () => {
      // A storage URL whose workspace segment belongs to ANOTHER tenant must never validate:
      // persisting it would let response-deletion cleanup delete that tenant's file by storageId.
      const responseData = {
        [elementId]: [
          `/storage/otherWorkspace/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
        ],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("should reject scoped URLs for a different survey", () => {
      const responseData = {
        [elementId]: [
          `/storage/${workspaceId}/private/surveys/otherSurvey/elements/${elementId}/report--fid--abc.pdf`,
        ],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("should reject scoped URLs for a different element", () => {
      const responseData = {
        [elementId]: [
          `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/otherElement/report--fid--abc.pdf`,
        ],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("should reject external URLs", () => {
      const responseData = {
        [elementId]: ["https://example.com/report--fid--abc.pdf"],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("should reject file extensions not allowed by the matching upload element", () => {
      const responseData = {
        [elementId]: [
          `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/image--fid--abc.png`,
        ],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("should accept an app-origin absolute URL (the shape a GET response returns for re-submission)", () => {
      // A response GET resolves the stored relative URL to an absolute one against the app's base
      // (resolveStorageUrl); re-submitting that value must still validate. Build it via the same
      // helper so the origin matches whatever WEBAPP_URL is in the test environment.
      const absoluteUrl = resolveStorageUrl(
        `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
        "private"
      );
      const responseData = { [elementId]: [absoluteUrl] };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(true);
    });

    test("should reject a foreign-origin absolute URL even when its path is correctly scoped", () => {
      // A scoped path under a non-app origin must not slip through — otherwise an attacker could
      // persist a link that renders to users pointing at an arbitrary host.
      const responseData = {
        [elementId]: [
          `https://attacker.example.com/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
        ],
      };

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    // ENG-1981 review (Anshuman): file URLs uploaded before #8044 are only 4 parts
    // (/storage/{prefix}/private/{file}) and never recorded a survey/element. A management caller
    // replaying such a stored response (backfills, re-imports, two-way integrations) must still
    // validate the URL — but only when {prefix} is a storage namespace the workspace owns, so
    // cross-tenant deletion stays closed. legacyOwnedStoragePrefixes carries the owned prefixes
    // (workspace id + Workspace.legacyEnvironmentId); it is empty for the client widget path.
    describe("legacy 4-part URLs (management replay of pre-#8044 responses)", () => {
      const legacyEnvironmentId = "env_legacy_abc";

      test("accepts a legacy URL whose prefix is the workspace id (Formbricks 5 shape)", () => {
        const responseData = {
          [elementId]: [`/storage/${workspaceId}/private/resume--fid--u1.pdf`],
        };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [workspaceId, legacyEnvironmentId],
          })
        ).toBe(true);
      });

      test("accepts a legacy URL whose prefix is the workspace's legacyEnvironmentId (pre-Formbricks 5 shape)", () => {
        const responseData = {
          [elementId]: [`/storage/${legacyEnvironmentId}/private/resume--fid--u1.pdf`],
        };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [workspaceId, legacyEnvironmentId],
          })
        ).toBe(true);
      });

      test("accepts an app-origin absolute legacy URL whose prefix is owned", () => {
        const absoluteUrl = resolveStorageUrl(
          `/storage/${legacyEnvironmentId}/private/resume--fid--u1.pdf`,
          "private"
        );
        const responseData = { [elementId]: [absoluteUrl] };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [workspaceId, legacyEnvironmentId],
          })
        ).toBe(true);
      });

      test("rejects a legacy URL whose prefix belongs to another tenant (cross-tenant, ENG-1981)", () => {
        // The prefix is the only part that decides whose file a later cleanup deletes, so a legacy
        // URL naming a prefix this workspace does not own must never validate.
        const responseData = {
          [elementId]: [`/storage/env_other_tenant/private/resume--fid--u1.pdf`],
        };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [workspaceId, legacyEnvironmentId],
          })
        ).toBe(false);
      });

      test("rejects a legacy public URL even when the prefix is owned (file-upload answers are private)", () => {
        const responseData = {
          [elementId]: [`/storage/${workspaceId}/public/resume--fid--u1.pdf`],
        };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [workspaceId, legacyEnvironmentId],
          })
        ).toBe(false);
      });

      test("rejects a legacy URL when no owned prefixes are supplied (client widget path stays strict)", () => {
        const responseData = {
          [elementId]: [`/storage/${workspaceId}/private/resume--fid--u1.pdf`],
        };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [],
          })
        ).toBe(false);
      });

      test("still accepts the current scoped 8-part shape when owned prefixes are supplied", () => {
        const responseData = {
          [elementId]: [
            `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
          ],
        };

        expect(
          validateClientFileUploads({
            data: responseData,
            workspaceId,
            surveyId: uploadSurveyId,
            blocks,
            legacyOwnedStoragePrefixes: [workspaceId, legacyEnvironmentId],
          })
        ).toBe(true);
      });
    });

    describe("questions-only surveys (legacy shape passed by all four management routes)", () => {
      const questions = [
        {
          id: elementId,
          type: "fileUpload" as const,
          allowedFileExtensions: ["pdf"],
        },
      ] as unknown as TSurveyQuestion[];

      test("accepts a scoped URL resolved from a fileUpload question", () => {
        const responseData = {
          [elementId]: [
            `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
          ],
        };

        expect(
          validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, questions })
        ).toBe(true);
      });

      test("rejects a cross-tenant URL resolved from a fileUpload question", () => {
        const responseData = {
          [elementId]: [
            `/storage/otherWorkspace/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
          ],
        };

        expect(
          validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, questions })
        ).toBe(false);
      });
    });

    test("returns true when there is no response data", () => {
      expect(
        validateClientFileUploads({ data: undefined, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(true);
    });

    test("rejects when a file-upload answer is not an array", () => {
      const responseData = {
        [elementId]: `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
      } as unknown as TResponseData;

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });

    test("rejects when a file-upload answer array contains a non-string entry", () => {
      const responseData = {
        [elementId]: [
          `/storage/${workspaceId}/private/surveys/${uploadSurveyId}/elements/${elementId}/report--fid--abc.pdf`,
          123,
        ],
      } as unknown as TResponseData;

      expect(
        validateClientFileUploads({ data: responseData, workspaceId, surveyId: uploadSurveyId, blocks })
      ).toBe(false);
    });
  });
});
