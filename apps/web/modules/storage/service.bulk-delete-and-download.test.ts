import {
  type MockedDeleteFilesByPrefixReturn,
  deleteFilesByPrefix,
  getFileStream,
  logger,
  mockUUID,
} from "./__mocks__/service-setup";
import { randomUUID } from "crypto";
import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { StorageErrorCode } from "@formbricks/storage";
import {
  deleteSurveyUploadFolder,
  deleteWorkspaceFilesBestEffort,
  getFileStreamForDownload,
} from "./service";

type MockedFileStreamReturn = Awaited<ReturnType<typeof getFileStream>>;

describe("storage service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(randomUUID).mockReturnValue(mockUUID);
  });

  // ENG-3197: this is the guarantee both deletion paths lean on. It runs after the database cascade
  // has committed, so it must never throw, and it must never drop the legacy prefix.
  describe("deleteWorkspaceFilesBestEffort", () => {
    const mockSuccessResult = { ok: true, data: undefined } as MockedDeleteFilesByPrefixReturn;

    test("should delete both the workspace prefix and the legacy environment prefix", async () => {
      vi.mocked(deleteFilesByPrefix).mockResolvedValue(mockSuccessResult);

      await deleteWorkspaceFilesBestEffort({ id: "ws-456", legacyEnvironmentId: "env-123" });

      expect(deleteFilesByPrefix).toHaveBeenCalledTimes(2);
      expect(deleteFilesByPrefix).toHaveBeenCalledWith("ws-456", { keep: undefined });
      expect(deleteFilesByPrefix).toHaveBeenCalledWith("env-123", { keep: undefined });
      expect(logger.error).not.toHaveBeenCalled();
    });

    test("keeps the files a surviving brand kit still shows, under both prefixes", async () => {
      vi.mocked(deleteFilesByPrefix).mockResolvedValue(mockSuccessResult);
      const keep = new Set(["ws-456/public/logo.png", "env-123/public/old.png"]);

      await deleteWorkspaceFilesBestEffort({ id: "ws-456", legacyEnvironmentId: "env-123" }, keep);

      expect(deleteFilesByPrefix).toHaveBeenCalledWith("ws-456", { keep });
      expect(deleteFilesByPrefix).toHaveBeenCalledWith("env-123", { keep });
    });

    test.each([
      ["null", null],
      ["undefined", undefined],
    ])("should not pass a %s legacyEnvironmentId through as a prefix", async (_label, legacyId) => {
      vi.mocked(deleteFilesByPrefix).mockResolvedValue(mockSuccessResult);

      await deleteWorkspaceFilesBestEffort({ id: "ws-456", legacyEnvironmentId: legacyId });

      expect(deleteFilesByPrefix).toHaveBeenCalledTimes(1);
      expect(deleteFilesByPrefix).toHaveBeenCalledWith("ws-456", { keep: undefined });
    });

    test("should log and report failure when the storage call returns an error", async () => {
      vi.mocked(deleteFilesByPrefix).mockResolvedValue({
        ok: false,
        error: { code: StorageErrorCode.S3CredentialsError },
      });

      await expect(
        deleteWorkspaceFilesBestEffort({ id: "ws-456", legacyEnvironmentId: null })
      ).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalled();
    });

    test("should log and resolve when the storage call rejects", async () => {
      vi.mocked(deleteFilesByPrefix).mockRejectedValue(new Error("bucket unreachable"));

      await expect(
        deleteWorkspaceFilesBestEffort({ id: "ws-456", legacyEnvironmentId: "env-123" })
      ).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalled();
    });
  });

  // ENG-3373: runs after a survey delete has committed, so it must never throw; ENG-3612: it reports
  // the outcome so the cleanup drain can retry.
  describe("deleteSurveyUploadFolder", () => {
    test("should delete only the survey's own upload folder", async () => {
      vi.mocked(deleteFilesByPrefix).mockResolvedValue({
        ok: true,
        data: undefined,
      });

      await expect(deleteSurveyUploadFolder({ workspaceId: "ws-456", surveyId: "survey-1" })).resolves.toBe(
        true
      );

      // Must match the key the client upload route writes, and end in "/" so survey-1 cannot also
      // match survey-10.
      expect(deleteFilesByPrefix).toHaveBeenCalledTimes(1);
      expect(deleteFilesByPrefix).toHaveBeenCalledWith("ws-456/private/surveys/survey-1/");
      expect(logger.error).not.toHaveBeenCalled();
    });

    test("should log and resolve when the storage call returns an error", async () => {
      vi.mocked(deleteFilesByPrefix).mockResolvedValue({
        ok: false,
        error: { code: StorageErrorCode.S3CredentialsError },
      });

      await expect(deleteSurveyUploadFolder({ workspaceId: "ws-456", surveyId: "survey-1" })).resolves.toBe(
        false
      );

      expect(logger.error).toHaveBeenCalled();
    });

    test("should log and report failure when the storage call rejects", async () => {
      vi.mocked(deleteFilesByPrefix).mockRejectedValue(new Error("bucket unreachable"));

      await expect(deleteSurveyUploadFolder({ workspaceId: "ws-456", surveyId: "survey-1" })).resolves.toBe(
        false
      );

      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe("getFileStreamForDownload", () => {
    // Regression: `fileName` comes from the `[...filePath]` route param and the key is
    // `${id}/${accessType}/${fileName}`, so a `..` segment let a caller name an object outside their
    // own workspace prefix — reachable with no auth at all through the `public/` access type, which
    // skips authorizePrivateDownload. The `%2e` case is a `%252e%252e` URL after Next's own param decoding:
    // the name is not decoded into the key, but it is still refused so the guard does not depend on a proxy
    // or backend leaving `%2e` alone.
    test.each([
      "../../ws-victim/private/secret.pdf",
      "sub/../../../ws-victim/private/secret.pdf",
      "%2e%2e/%2e%2e/ws-victim/private/secret.pdf",
      "./secret.pdf",
      // A bare `%` elsewhere in the name must not stop the encoded traversal being read.
      "%2e%2e/100%--fid--1.png",
      "%2e%2e%2f100%--fid--1.png",
      "a%2f..%2fb",
    ])("should reject traversal in the file name: %s", async (fileName) => {
      const result = await getFileStreamForDownload(fileName, "ws-attacker", "public");

      expect(result.ok).toBe(false);
      expect(getFileStream).not.toHaveBeenCalled();
    });

    test("should still allow nested file paths without dot segments", async () => {
      const mockStreamResult = {
        ok: true,
        data: { body: new ReadableStream(), contentType: "image/jpeg", contentLength: 1 },
      } as MockedFileStreamReturn;
      vi.mocked(getFileStream).mockResolvedValue(mockStreamResult);

      const result = await getFileStreamForDownload("survey-1/q-2/file.jpg", "ws-456", "public");

      expect(result.ok).toBe(true);
      expect(getFileStream).toHaveBeenCalledWith("ws-456/public/survey-1/q-2/file.jpg");
    });

    test("should return file stream for public file", async () => {
      const mockStream = new ReadableStream();
      const mockStreamResult = {
        ok: true,
        data: {
          body: mockStream,
          contentType: "image/jpeg",
          contentLength: 12345,
        },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockStreamResult);

      const result = await getFileStreamForDownload("test-image.jpg", "env-123", "public");

      assert.isTrue(result.ok);
      expect(result.data.body).toBe(mockStream);
      expect(result.data.contentType).toBe("image/jpeg");
      expect(result.data.contentLength).toBe(12345);
      expect(getFileStream).toHaveBeenCalledWith("env-123/public/test-image.jpg");
    });

    test("should return file stream for private file", async () => {
      const mockStream = new ReadableStream();
      const mockStreamResult = {
        ok: true,
        data: {
          body: mockStream,
          contentType: "application/pdf",
          contentLength: 54321,
        },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockStreamResult);

      const result = await getFileStreamForDownload("document.pdf", "env-456", "private");

      assert.isTrue(result.ok);
      expect(result.data.contentType).toBe("application/pdf");
      expect(getFileStream).toHaveBeenCalledWith("env-456/private/document.pdf");
    });

    // Regression (ENG-3077): the route hands over the name its router already decoded once, and objects
    // are stored under that name. A second decode turned a stored `%20` into a space (a key that does not
    // exist) and threw on a bare `%`.
    test.each([
      ["a literal %20", "Test%20tiara--fid--1.png"],
      ["a bare %", "100%--fid--1.png"],
    ])("should build the key from the name as given, with %s", async (_label, fileName) => {
      const mockStreamResult = {
        ok: true,
        data: { body: new ReadableStream(), contentType: "image/png", contentLength: 1000 },
      } as MockedFileStreamReturn;
      vi.mocked(getFileStream).mockResolvedValue(mockStreamResult);

      const result = await getFileStreamForDownload(fileName, "env-123", "private");

      expect(result.ok).toBe(true);
      expect(getFileStream).toHaveBeenCalledWith(`env-123/private/${fileName}`);
    });

    test("should retry the fallback id with the same name as given", async () => {
      vi.mocked(getFileStream)
        .mockResolvedValueOnce({
          ok: false,
          error: { code: StorageErrorCode.FileNotFoundError },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: { body: new ReadableStream(), contentType: "image/png", contentLength: 1 },
        });

      const result = await getFileStreamForDownload(
        "Test%20tiara--fid--1.png",
        "ws-456",
        "private",
        "env-123"
      );

      expect(result.ok).toBe(true);
      expect(getFileStream).toHaveBeenNthCalledWith(1, "ws-456/private/Test%20tiara--fid--1.png");
      expect(getFileStream).toHaveBeenNthCalledWith(2, "env-123/private/Test%20tiara--fid--1.png");
    });

    // Regression (ENG-7751): editor uploads were linked with their name encoded twice, so `My logo.png`
    // arrives as `My%20logo.png`. Once the name as given misses on every id, it is tried decoded once more.
    test("should find a double-encoded link's object under the name decoded once more", async () => {
      const notFound = { ok: false, error: { code: StorageErrorCode.FileNotFoundError } } as const;
      vi.mocked(getFileStream)
        .mockResolvedValueOnce(notFound)
        .mockResolvedValueOnce(notFound)
        .mockResolvedValueOnce({
          ok: true,
          data: { body: new ReadableStream(), contentType: "image/png", contentLength: 1 },
        });

      const result = await getFileStreamForDownload("My%20logo--fid--1.png", "ws-456", "public", "env-123");

      expect(result.ok).toBe(true);
      expect(vi.mocked(getFileStream).mock.calls.map(([key]) => key)).toEqual([
        "ws-456/public/My%20logo--fid--1.png",
        "env-123/public/My%20logo--fid--1.png",
        "ws-456/public/My logo--fid--1.png",
      ]);
    });

    test("should not retry a name that does not decode or decodes to itself", async () => {
      vi.mocked(getFileStream).mockResolvedValue({
        ok: false,
        error: { code: StorageErrorCode.FileNotFoundError },
      });

      await getFileStreamForDownload("100%--fid--1.png", "ws-456", "public");
      await getFileStreamForDownload("plain--fid--1.png", "ws-456", "public");

      expect(vi.mocked(getFileStream).mock.calls.map(([key]) => key)).toEqual([
        "ws-456/public/100%--fid--1.png",
        "ws-456/public/plain--fid--1.png",
      ]);
    });

    // A private download is authorized on the survey scope read from the name as given; a decoded retry could
    // name another scope (`%73urveys` → `surveys`, `%2F` → `/`) that check never saw.
    test.each([
      ["a private name with an encoded scope", "private", "%73urveys/srv-1/elements/el-1/file--fid--1.png"],
      [
        "a private name with an encoded separator",
        "private",
        "surveys%2Fsrv-1%2Felements%2Fel-1%2Ff--fid--1.png",
      ],
      ["a private name with an encoded space", "private", "My%20logo--fid--1.png"],
      ["a public twice-encoded dot segment", "public", "%252e%252e/file--fid--1.png"],
    ] as const)("should not retry %s", async (_label, accessType, fileName) => {
      vi.mocked(getFileStream).mockResolvedValue({
        ok: false,
        error: { code: StorageErrorCode.FileNotFoundError },
      });

      await getFileStreamForDownload(fileName, "ws-456", accessType);

      expect(
        vi
          .mocked(getFileStream)
          .mock.calls.map(([key]) => key)
          .every((key) => key.includes(fileName))
      ).toBe(true);
    });

    test("should not retry the decoded name after an error other than not found", async () => {
      vi.mocked(getFileStream).mockResolvedValue({ ok: false, error: { code: StorageErrorCode.Unknown } });

      const result = await getFileStreamForDownload("My%20logo--fid--1.png", "ws-456", "public");

      expect(result.ok).toBe(false);
      expect(getFileStream).toHaveBeenCalledTimes(1);
    });

    test("should return error when getFileStream fails with FileNotFoundError and no fallback", async () => {
      const mockErrorResult = {
        ok: false,
        error: {
          code: StorageErrorCode.FileNotFoundError,
        },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockErrorResult);

      const result = await getFileStreamForDownload("missing-file.jpg", "env-123", "public");

      expect(result).toMatchObject({ ok: false, error: { code: StorageErrorCode.FileNotFoundError } });
      expect(getFileStream).toHaveBeenCalledTimes(1);
    });

    test("should fall back to fallbackId path when primary path returns FileNotFoundError", async () => {
      const mockErrorResult = {
        ok: false,
        error: { code: StorageErrorCode.FileNotFoundError },
      } as MockedFileStreamReturn;

      const mockStream = new ReadableStream();
      const mockStreamResult = {
        ok: true,
        data: { body: mockStream, contentType: "image/jpeg", contentLength: 5000 },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValueOnce(mockErrorResult).mockResolvedValueOnce(mockStreamResult);

      const result = await getFileStreamForDownload("legacy-file.jpg", "ws-456", "public", "env-123");

      expect(result.ok).toBe(true);
      expect(getFileStream).toHaveBeenCalledTimes(2);
      expect(getFileStream).toHaveBeenNthCalledWith(1, "ws-456/public/legacy-file.jpg");
      expect(getFileStream).toHaveBeenNthCalledWith(2, "env-123/public/legacy-file.jpg");
    });

    test("should not fall back when primary path succeeds", async () => {
      const mockStream = new ReadableStream();
      const mockStreamResult = {
        ok: true,
        data: { body: mockStream, contentType: "image/jpeg", contentLength: 5000 },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockStreamResult);

      const result = await getFileStreamForDownload("file.jpg", "ws-456", "public", "env-123");

      expect(result.ok).toBe(true);
      expect(getFileStream).toHaveBeenCalledTimes(1);
      expect(getFileStream).toHaveBeenCalledWith("ws-456/public/file.jpg");
    });

    test("should not fall back on non-FileNotFound errors", async () => {
      const mockErrorResult = {
        ok: false,
        error: { code: StorageErrorCode.S3ClientError },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockErrorResult);

      const result = await getFileStreamForDownload("file.jpg", "ws-456", "public", "env-123");

      expect(result.ok).toBe(false);
      expect(getFileStream).toHaveBeenCalledTimes(1);
    });

    test("should return error when getFileStream fails with S3ClientError", async () => {
      const mockErrorResult = {
        ok: false,
        error: {
          code: StorageErrorCode.S3ClientError,
        },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockErrorResult);

      const result = await getFileStreamForDownload("some-file.jpg", "env-123", "public");

      expect(result).toMatchObject({ ok: false, error: { code: StorageErrorCode.S3ClientError } });
    });

    test("should handle unexpected errors and return unknown error", async () => {
      vi.mocked(getFileStream).mockRejectedValue(new Error("Unexpected S3 error"));

      const result = await getFileStreamForDownload("test-file.jpg", "env-123", "public");

      expect(result).toMatchObject({ ok: false, error: { code: StorageErrorCode.Unknown } });
      expect(logger.error).toHaveBeenCalledWith(
        { err: { errName: "Error", errStack: expect.any(String) } },
        "Error getting file stream for download"
      );
    });

    test("should handle filename with fid pattern", async () => {
      const mockStream = new ReadableStream();
      const mockStreamResult = {
        ok: true,
        data: {
          body: mockStream,
          contentType: "image/jpeg",
          contentLength: 5000,
        },
      } as MockedFileStreamReturn;

      vi.mocked(getFileStream).mockResolvedValue(mockStreamResult);

      const result = await getFileStreamForDownload("photo--fid--abc123-def456.jpg", "env-123", "public");

      expect(result.ok).toBe(true);
      expect(getFileStream).toHaveBeenCalledWith("env-123/public/photo--fid--abc123-def456.jpg");
    });
  });
});
