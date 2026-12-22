import { mockGetOriginalFileNameFromUrl } from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { StorageErrorCode } from "@formbricks/storage";
import { ZAllowedFileExtension } from "@formbricks/types/storage";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyQuestion } from "@formbricks/types/surveys/types";
import {
  isAllowedFileExtension,
  sanitizeFileName,
  validateSingleFile,
  validateSurveyAllowsUpload,
} from "@/modules/storage/utils";

describe("storage utils", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    // Default: derive filename from URL path for positive-path tests
    mockGetOriginalFileNameFromUrl.mockImplementation((url: string) => {
      try {
        return new URL(url).pathname.split("/").filter(Boolean).pop();
      } catch {
        return undefined;
      }
    });
  });

  describe("sanitizeFileName", () => {
    test("returns empty string for empty input", () => {
      expect(sanitizeFileName("")).toBe("");
    });

    test("keeps a normal filename unchanged", () => {
      expect(sanitizeFileName("photo.jpg")).toBe("photo.jpg");
    });

    test("replaces slashes and backslashes with dashes", () => {
      expect(sanitizeFileName("a/b\\c.txt")).toBe("a-b-c.txt");
    });

    test("removes reserved and control characters including #", () => {
      expect(sanitizeFileName("we<>:\"|?*`'#ird.pdf")).toBe("weird.pdf");
      expect(sanitizeFileName("test#file.png")).toBe("testfile.png");
    });

    test("collapses whitespace and trims", () => {
      expect(sanitizeFileName("  my   file   name   .jpg  ")).toBe("my file name.jpg");
    });

    test("keeps only last extension when multiple dots present", () => {
      expect(sanitizeFileName("my.backup.file.pdf")).toBe("my.backup.file.pdf");
    });

    test("returns empty string for base of only hyphens or dots", () => {
      expect(sanitizeFileName("----.png")).toBe("");
      expect(sanitizeFileName("....png")).toBe("");
    });

    test("sanitizes extension to alphanumeric only", () => {
      expect(sanitizeFileName("file.pn#g")).toBe("file.png");
    });

    test("truncates overly long base name", () => {
      const longBase = "a".repeat(300);
      const result = sanitizeFileName(`${longBase}.txt`);
      // base should be cut to 200 chars
      expect(result).toBe(`${"a".repeat(200)}.txt`);
    });
  });

  describe("getErrorResponseFromStorageError", () => {
    test("returns appropriate responses for each storage error code", async () => {
      // Spy on real module; keep behavior isolated to this test
      const responseMod = await import("@/app/lib/api/response");
      const spyNotFound = vi
        .spyOn(responseMod.responses, "notFoundResponse")
        .mockImplementation(
          (_entity: string, _id?: string | null, _public?: boolean) => new Response(null, { status: 404 })
        );
      const spyBadReq = vi
        .spyOn(responseMod.responses, "badRequestResponse")
        .mockImplementation(
          (_msg: string, _details?: unknown, _public?: boolean) => new Response(null, { status: 400 })
        );
      const spyISE = vi
        .spyOn(responseMod.responses, "internalServerErrorResponse")
        .mockImplementation((msg: string, _public?: boolean, details = {}) =>
          Response.json({ code: "internal_server_error", message: msg, details }, { status: 500 })
        );

      const { getErrorResponseFromStorageError } = await import("@/modules/storage/utils");

      // FileNotFoundError uses notFoundResponse with details.fileName or null
      const r404 = getErrorResponseFromStorageError(
        { code: StorageErrorCode.FileNotFoundError },
        {
          fileName: "file.png",
        }
      );
      expect(r404.status).toBe(404);

      // InvalidInput -> 400
      const r400 = getErrorResponseFromStorageError(
        { code: StorageErrorCode.InvalidInput },
        {
          reason: "bad",
        }
      );
      expect(r400.status).toBe(400);

      // S3 related and Unknown -> 500
      const r500a = getErrorResponseFromStorageError({ code: StorageErrorCode.S3ClientError });
      expect(r500a.status).toBe(500);
      await expect(r500a.json()).resolves.toMatchObject({
        message: "File storage is not configured correctly. Please check your file upload settings.",
        details: { storage_error_code: StorageErrorCode.S3ClientError },
      });
      const r500b = getErrorResponseFromStorageError({ code: StorageErrorCode.S3CredentialsError });
      expect(r500b.status).toBe(500);
      await expect(r500b.json()).resolves.toMatchObject({
        message: "File storage is not configured correctly. Please check your file upload settings.",
        details: { storage_error_code: StorageErrorCode.S3CredentialsError },
      });
      const r500c = getErrorResponseFromStorageError({ code: StorageErrorCode.Unknown });
      expect(r500c.status).toBe(500);

      // Default branch (unknown string) -> 500
      const r500d = getErrorResponseFromStorageError({
        code: "something_else" as Parameters<typeof getErrorResponseFromStorageError>[0]["code"],
      });
      expect(r500d.status).toBe(500);

      spyNotFound.mockRestore();
      spyBadReq.mockRestore();
      spyISE.mockRestore();
    });
  });

  describe("getOriginalFileNameFromUrl (actual)", () => {
    test("extracts original name from full URL with fid and extension", async () => {
      const { getOriginalFileNameFromUrl } =
        await vi.importActual<typeof import("@/modules/storage/utils")>("@/modules/storage/utils");
      const url = "https://cdn.example.com/storage/env/public/photo--fid--12345.png?x=1#hash";
      expect(getOriginalFileNameFromUrl(url)).toBe("photo.png");
    });

    test("handles /storage/ relative path and missing fid", async () => {
      const { getOriginalFileNameFromUrl } =
        await vi.importActual<typeof import("@/modules/storage/utils")>("@/modules/storage/utils");
      const path = "/storage/env/public/Document%20Name.pdf";
      // Function extracts filename, not full path
      expect(getOriginalFileNameFromUrl(path)).toBe("Document Name.pdf");
    });

    // ENG-3077: a literal `%` is stored as `%25` in the URL, and the display name is that URL decoded once.
    test.each([
      ["a literal %20", "/storage/env/private/Test%2520tiara--fid--abc.png", "Test%20tiara.png"],
      ["a bare %", "/storage/env/private/100%25--fid--abc.png", "100%.png"],
    ])("shows a file name with %s as it was uploaded", async (_label, url, expected) => {
      const { getOriginalFileNameFromUrl } =
        await vi.importActual<typeof import("@/modules/storage/utils")>("@/modules/storage/utils");
      expect(getOriginalFileNameFromUrl(url)).toBe(expected);
    });

    test("returns empty string on invalid URL input", async () => {
      const { getOriginalFileNameFromUrl } =
        await vi.importActual<typeof import("@/modules/storage/utils")>("@/modules/storage/utils");
      expect(getOriginalFileNameFromUrl("ht!tp://%$^&")).toBe("");
    });
  });

  describe("isAllowedFileExtension", () => {
    test("should return false for a file with no extension", () => {
      expect(isAllowedFileExtension("filename")).toBe(false);
    });

    test("should return false for a file with extension not in allowed list", () => {
      expect(isAllowedFileExtension("malicious.exe")).toBe(false);
      expect(isAllowedFileExtension("script.php")).toBe(false);
      expect(isAllowedFileExtension("config.js")).toBe(false);
      expect(isAllowedFileExtension("page.html")).toBe(false);
    });

    test("should return true for an allowed file extension", () => {
      Object.values(ZAllowedFileExtension.enum).forEach((ext) => {
        expect(isAllowedFileExtension(`file.${ext}`)).toBe(true);
      });
    });

    test("should handle case insensitivity correctly", () => {
      expect(isAllowedFileExtension("image.PNG")).toBe(true);
      expect(isAllowedFileExtension("document.PDF")).toBe(true);
    });

    test("should handle filenames with multiple dots", () => {
      expect(isAllowedFileExtension("example.backup.pdf")).toBe(true);
      expect(isAllowedFileExtension("document.old.exe")).toBe(false);
    });
  });

  describe("validateSingleFile", () => {
    test("should return true for allowed file extension", () => {
      mockGetOriginalFileNameFromUrl.mockReturnValueOnce("image.jpg");
      expect(validateSingleFile("https://example.com/image.jpg", ["jpg", "png"])).toBe(true);
    });

    test("should return false for disallowed file extension", () => {
      mockGetOriginalFileNameFromUrl.mockReturnValueOnce("malicious.exe");
      expect(validateSingleFile("https://example.com/malicious.exe", ["jpg", "png"])).toBe(false);
    });

    test("should return true when no allowed extensions are specified", () => {
      mockGetOriginalFileNameFromUrl.mockReturnValueOnce("image.jpg");
      expect(validateSingleFile("https://example.com/image.jpg")).toBe(true);
    });

    test("should return false when file has no extension", () => {
      mockGetOriginalFileNameFromUrl.mockReturnValueOnce("filewithoutextension");
      expect(validateSingleFile("https://example.com/filewithoutextension", ["jpg"])).toBe(false);
    });
  });

  describe("validateSurveyAllowsUpload", () => {
    test("should allow a matching extension from a modern file upload block element", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "element1",
              type: "fileUpload" as const,
              allowedFileExtensions: ["pdf"],
            },
          ],
        },
      ] as unknown as TSurveyBlock[];

      expect(validateSurveyAllowsUpload({ fileName: "report.pdf", elementId: "element1", blocks })).toEqual({
        ok: true,
      });
    });

    test("should allow a matching extension from a legacy file upload question", () => {
      const questions = [
        {
          id: "question1",
          type: "fileUpload" as const,
          allowedFileExtensions: ["png"],
        },
      ] as TSurveyQuestion[];

      expect(
        validateSurveyAllowsUpload({ fileName: "image.png", elementId: "question1", questions })
      ).toEqual({ ok: true });
    });

    test("should allow any globally safe extension when a file upload has no survey restriction", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "element1",
              type: "fileUpload" as const,
            },
          ],
        },
      ] as unknown as TSurveyBlock[];

      expect(validateSurveyAllowsUpload({ fileName: "report.pdf", elementId: "element1", blocks })).toEqual({
        ok: true,
      });
    });

    test("should reject surveys without file upload blocks or questions", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "element1",
              type: "openText" as const,
            },
          ],
        },
      ] as unknown as TSurveyBlock[];
      const questions = [
        {
          id: "question1",
          type: "openText" as const,
        },
      ] as TSurveyQuestion[];

      expect(
        validateSurveyAllowsUpload({ fileName: "report.pdf", elementId: "question1", blocks, questions })
      ).toEqual({
        ok: false,
        reason: "no_file_upload_element",
      });
    });

    test("should reject when no file upload entry allows the requested extension", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "element1",
              type: "fileUpload" as const,
              allowedFileExtensions: ["jpg"],
            },
            {
              id: "element2",
              type: "fileUpload" as const,
              allowedFileExtensions: ["png"],
            },
          ],
        },
      ] as unknown as TSurveyBlock[];

      expect(validateSurveyAllowsUpload({ fileName: "report.pdf", elementId: "element2", blocks })).toEqual({
        ok: false,
        reason: "file_extension_not_allowed",
      });
    });

    test("should allow when any file upload entry permits the requested extension", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "element1",
              type: "fileUpload" as const,
              allowedFileExtensions: ["jpg"],
            },
            {
              id: "element2",
              type: "fileUpload" as const,
              allowedFileExtensions: ["pdf"],
            },
          ],
        },
      ] as unknown as TSurveyBlock[];

      expect(validateSurveyAllowsUpload({ fileName: "report.pdf", elementId: "element2", blocks })).toEqual({
        ok: true,
      });
    });

    test("should reject files without a globally safe extension even when the survey has an unrestricted upload", () => {
      const questions = [
        {
          id: "question1",
          type: "fileUpload" as const,
        },
      ] as TSurveyQuestion[];

      expect(validateSurveyAllowsUpload({ fileName: "report", elementId: "question1", questions })).toEqual({
        ok: false,
        reason: "file_extension_not_allowed",
      });
      expect(
        validateSurveyAllowsUpload({ fileName: "malware.exe", elementId: "question1", questions })
      ).toEqual({
        ok: false,
        reason: "file_extension_not_allowed",
      });
    });

    test("should reject an element id that is not the file upload element", () => {
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "element1",
              type: "fileUpload" as const,
              allowedFileExtensions: ["pdf"],
            },
          ],
        },
      ] as unknown as TSurveyBlock[];

      expect(validateSurveyAllowsUpload({ fileName: "report.pdf", elementId: "element2", blocks })).toEqual({
        ok: false,
        reason: "file_upload_element_not_found",
      });
    });
  });

  describe("validateSurveyAllowsUpload for a Signature element", () => {
    const blocks = [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          { id: "sig1", type: "signature" as const },
          { id: "text1", type: "openText" as const },
        ],
      },
    ] as unknown as TSurveyBlock[];

    test("should allow a png upload for the Signature element", () => {
      expect(validateSurveyAllowsUpload({ fileName: "signature.png", elementId: "sig1", blocks })).toEqual({
        ok: true,
      });
    });

    // The upload route keeps the name as sent, so these would be stored under a name that a later write
    // refuses: the upload is refused instead.
    test.each([
      "sig.png",
      "SIGNATURE.PNG",
      "Signature.png",
      "my-signature.png",
      "signature.png.png",
      "a/signature.png",
    ])("should refuse the png name %s: a Signature upload is named signature.png", (fileName) => {
      expect(validateSurveyAllowsUpload({ fileName, elementId: "sig1", blocks })).toEqual({
        ok: false,
        reason: "file_name_not_allowed",
      });
    });

    test.each(["signature.pdf", "signature.jpg", "signature.svg", "signature.webp", "signature"])(
      "should refuse %s for the Signature element: png only",
      (fileName) => {
        expect(validateSurveyAllowsUpload({ fileName, elementId: "sig1", blocks })).toEqual({
          ok: false,
          reason: "file_extension_not_allowed",
        });
      }
    );

    test("should refuse an element that is not an upload element", () => {
      expect(validateSurveyAllowsUpload({ fileName: "a.png", elementId: "text1", blocks })).toEqual({
        ok: false,
        reason: "file_upload_element_not_found",
      });
    });

    test("should allow a png upload for a legacy Signature question", () => {
      const questions = [{ id: "legacy-sig", type: "signature" as const }] as unknown as TSurveyQuestion[];

      expect(
        validateSurveyAllowsUpload({ fileName: "signature.png", elementId: "legacy-sig", questions })
      ).toEqual({ ok: true });
      expect(
        validateSurveyAllowsUpload({ fileName: "signature.pdf", elementId: "legacy-sig", questions })
      ).toEqual({ ok: false, reason: "file_extension_not_allowed" });
    });

    test("should leave the File upload extension rules unchanged next to a Signature element", () => {
      const mixed = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            { id: "sig1", type: "signature" as const },
            { id: "file1", type: "fileUpload" as const, allowedFileExtensions: ["pdf"] },
            { id: "file2", type: "fileUpload" as const },
          ],
        },
      ] as unknown as TSurveyBlock[];

      expect(validateSurveyAllowsUpload({ fileName: "a.pdf", elementId: "file1", blocks: mixed })).toEqual({
        ok: true,
      });
      expect(validateSurveyAllowsUpload({ fileName: "a.png", elementId: "file1", blocks: mixed })).toEqual({
        ok: false,
        reason: "file_extension_not_allowed",
      });
      expect(validateSurveyAllowsUpload({ fileName: "a.jpg", elementId: "file2", blocks: mixed })).toEqual({
        ok: true,
      });
    });
  });
});
