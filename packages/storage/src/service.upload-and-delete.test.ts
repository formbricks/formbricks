import {
  listingPages,
  mockDeleteObjectsCommand,
  mockLogger,
  mockPaginateListObjectsV2,
  mockUpload,
} from "./__mocks__/service-setup";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mockDeleteObjectCommand = vi.mocked(DeleteObjectCommand);

describe("service.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  const mockConstants = {
    S3_BUCKET_NAME: "test-bucket",
  };

  describe("uploadFileStream", () => {
    beforeEach(() => {
      mockUpload.instances.length = 0;
      mockUpload.done.mockReset();
      mockUpload.abort.mockReset().mockResolvedValue(undefined);
    });

    const makeBody = async () => {
      const { Readable } = await import("node:stream");
      return Readable.from([Buffer.from("zip-bytes")]);
    };

    test("uploads the stream as a multipart upload with the object metadata", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      mockUpload.done.mockResolvedValueOnce({});

      const { uploadFileStream, UPLOAD_PART_SIZE_BYTES } = await import("./service");
      const body = await makeBody();
      const result = await uploadFileStream("ws/private/surveys/s/exports/e.zip", body, {
        contentType: "application/zip",
        contentDisposition: 'attachment; filename="e.zip"',
      });

      expect(result).toEqual({ ok: true, data: undefined });
      expect(mockUpload.instances).toHaveLength(1);
      expect(mockUpload.instances[0].params).toEqual({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "ws/private/surveys/s/exports/e.zip",
        Body: body,
        ContentType: "application/zip",
        ContentDisposition: 'attachment; filename="e.zip"',
        CacheControl: "no-store",
      });
      expect(mockUpload.instances[0].options).toMatchObject({
        partSize: UPLOAD_PART_SIZE_BYTES,
        leavePartsOnError: false,
      });
    });

    test("returns an error and destroys the body when the upload fails", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      mockUpload.done.mockRejectedValueOnce(
        Object.assign(new Error("Access Denied"), {
          name: "AccessDenied",
          $metadata: { httpStatusCode: 403 },
        })
      );

      const { uploadFileStream } = await import("./service");
      const body = await makeBody();
      const result = await uploadFileStream("k.zip", body, { contentType: "application/zip" });

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });
      expect(body.destroyed).toBe(true);
      const [loggedContext, loggedMessage] = mockLogger.error.mock.calls[0] as [
        { error: Record<string, unknown> },
        string,
      ];
      expect(loggedMessage).toBe("Failed to upload file stream");
      expect(loggedContext.error).not.toHaveProperty("message");
    });

    test("aborts the multipart upload when the signal fires", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      const controller = new AbortController();
      mockUpload.done.mockImplementationOnce(() => {
        controller.abort();
        return Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });

      const { uploadFileStream } = await import("./service");
      const result = await uploadFileStream("k.zip", await makeBody(), {
        contentType: "application/zip",
        signal: controller.signal,
      });

      expect(result.ok).toBe(false);
      expect(mockUpload.abort).toHaveBeenCalledTimes(1);
    });

    test("does not start an upload when the signal is already aborted", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      const controller = new AbortController();
      controller.abort();

      const { uploadFileStream } = await import("./service");
      const body = await makeBody();
      const result = await uploadFileStream("k.zip", body, {
        contentType: "application/zip",
        signal: controller.signal,
      });

      expect(result.ok).toBe(false);
      expect(mockUpload.instances).toHaveLength(0);
      expect(body.destroyed).toBe(true);
    });

    test("returns an error when the bucket is not configured", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants, S3_BUCKET_NAME: undefined }));

      const { uploadFileStream } = await import("./service");
      const result = await uploadFileStream("k.zip", await makeBody(), { contentType: "application/zip" });

      expect(result).toEqual({ ok: false, error: { code: "s3_credentials_error" } });
      expect(mockUpload.instances).toHaveLength(0);
    });
  });

  describe("deleteFile", () => {
    test("should return error if bucket name is not set", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
        S3_BUCKET_NAME: undefined,
      }));
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => ({
          send: vi.fn(),
        })),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("test-file.txt");

      expect(result).toEqual({ ok: false, error: { code: "s3_credentials_error" } });
    });

    test("should delete file from S3", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("files/to-delete.txt");

      expect(mockDeleteObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "files/to-delete.txt",
      });

      expect(mockS3Client.send).toHaveBeenCalledWith(expect.any(Object));

      expect(result).toEqual({ ok: true, data: undefined });
    });

    test("should handle different file keys for deletion", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("deep/nested/path/file.zip");

      expect(mockDeleteObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "deep/nested/path/file.zip",
      });

      expect(result).toEqual({ ok: true, data: undefined });
    });

    test("should not return anything", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("test-file.txt");

      expect(mockS3Client.send).toHaveBeenCalledWith(expect.any(Object));

      expect(result).toEqual({ ok: true, data: undefined });
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("test-file.txt");

      expect(result).toEqual({ ok: false, error: { code: "s3_client_error" } });
    });

    test("should handle s3Client.send throwing an error", async () => {
      vi.doMock("./constants", () => mockConstants);

      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(new Error("AWS Error")),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("test-file.txt");

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });
    });
  });

  describe("deleteFilesByPrefix", () => {
    test("should return error if bucket name is not set", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
        S3_BUCKET_NAME: undefined,
      }));
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => ({
          send: vi.fn(),
        })),
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/images/");

      expect(result).toEqual({ ok: false, error: { code: "s3_credentials_error" } });
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/images/");

      expect(result).toEqual({ ok: false, error: { code: "s3_client_error" } });
    });

    test("logs partial batch failures and still resolves successfully", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({
          Deleted: [{ Key: "uploads/ok-1.txt" }, { Key: "uploads/ok-2.txt" }],
          Errors: [{ Key: "uploads/fail.txt", Code: "AccessDenied", Message: "Denied" }],
        }),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const mockPaginator = listingPages({
        Contents: [{ Key: "uploads/ok-1.txt" }, { Key: "uploads/ok-2.txt" }, { Key: "uploads/fail.txt" }],
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/");

      expect(result.ok).toBe(true);
      expect(mockLogger.debug).toHaveBeenCalledWith({ count: 2 }, "Successfully deleted objects in batch");
      expect(mockLogger.error).toHaveBeenCalledWith(
        { errorCodes: { AccessDenied: 1 } },
        "Some objects failed to delete"
      );
      expect(mockLogger.warn).toHaveBeenCalledWith(
        { totalDeleted: 2, totalErrors: 1 },
        "Bulk delete completed with some failures"
      );
    });

    test("keeps the files named in `keep` and deletes the rest of the prefix", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      const mockS3Client = { send: vi.fn().mockResolvedValue({}) };
      vi.doMock("./client", () => ({ createS3Client: vi.fn(() => mockS3Client) }));
      const mockPaginator = listingPages(
        { Contents: [{ Key: "ws/public/logo.png" }, { Key: "ws/public/other.png" }] },
        { Contents: [{ Key: "ws/private/answer.pdf" }] }
      );
      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");
      const result = await deleteFilesByPrefix("ws/", { keep: new Set(["ws/public/logo.png"]) });

      expect(result.ok).toBe(true);
      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: { Objects: [{ Key: "ws/public/other.png" }, { Key: "ws/private/answer.pdf" }] },
      });
    });

    test("deletes nothing when every file under the prefix is kept", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      const mockS3Client = { send: vi.fn() };
      vi.doMock("./client", () => ({ createS3Client: vi.fn(() => mockS3Client) }));
      const mockPaginator = listingPages({ Contents: [{ Key: "ws/public/logo.png" }] });
      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");
      const result = await deleteFilesByPrefix("ws/", { keep: new Set(["ws/public/logo.png"]) });

      expect(result.ok).toBe(true);
      expect(mockS3Client.send).not.toHaveBeenCalled();
    });

    test("should delete multiple files with given prefix", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}), // DeleteObjectsCommand response
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return pages with files
      const mockPaginator = listingPages({
        Contents: [
          { Key: "uploads/images/file1.jpg" },
          { Key: "uploads/images/file2.png" },
          { Key: "uploads/images/subfolder/file3.gif" },
        ],
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/images/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "uploads/images/",
        }
      );

      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: [
            { Key: "uploads/images/file1.jpg" },
            { Key: "uploads/images/file2.png" },
            { Key: "uploads/images/subfolder/file3.gif" },
          ],
        },
      });

      expect(mockS3Client.send).toHaveBeenCalledTimes(1);

      expect(result).toEqual({ ok: true, data: undefined });
    });

    test("should handle empty result list (no files found)", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn(),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return empty pages
      const mockPaginator = listingPages({
        Contents: undefined, // No files found
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/non-existent/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "uploads/non-existent/",
        }
      );

      // Should not call DeleteObjectsCommand when no files found
      expect(mockDeleteObjectsCommand).not.toHaveBeenCalled();
      expect(mockS3Client.send).not.toHaveBeenCalled();

      expect(result).toEqual({ ok: true, data: undefined });
    });
  });
});
