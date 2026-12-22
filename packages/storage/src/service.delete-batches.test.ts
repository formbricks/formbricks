import {
  type Paginator,
  listingPages,
  mockCreatePresignedPost,
  mockDeleteObjectsCommand,
  mockGetSignedUrl,
  mockLogger,
  mockPaginateListObjectsV2,
} from "./__mocks__/service-setup";
import { type ListObjectsV2CommandOutput } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, test, vi } from "vitest";

// eslint-disable-next-line require-yield, typescript/require-await -- the listing fails before it yields a page
async function* failingListing(error: Error): Paginator<ListObjectsV2CommandOutput> {
  throw error;
}

describe("service.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  const mockConstants = {
    S3_BUCKET_NAME: "test-bucket",
  };

  describe("deleteFilesByPrefix", () => {
    test("should handle empty Contents array", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn(),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return empty array
      const mockPaginator = listingPages({
        Contents: [], // Empty array
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/empty/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "uploads/empty/",
        }
      );

      // Should not call DeleteObjectsCommand when Contents is empty
      expect(mockDeleteObjectsCommand).not.toHaveBeenCalled();
      expect(mockS3Client.send).not.toHaveBeenCalled();

      expect(result).toEqual({ ok: true, data: undefined });
    });

    test("should handle different prefix patterns", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}), // DeleteObjectsCommand response
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return a single file
      const mockPaginator = listingPages({
        Contents: [{ Key: "surveys/123/responses/response1.json" }],
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("surveys/123/responses/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "surveys/123/responses/",
        }
      );

      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: [{ Key: "surveys/123/responses/response1.json" }],
        },
      });

      expect(result.ok).toBe(true);
    });

    test("should handle ListObjectsCommand throwing an error", async () => {
      vi.doMock("./constants", () => mockConstants);

      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(new Error("AWS ListObjects Error")),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/test/");

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });
    });

    test("should handle DeleteObjectsCommand throwing an error", async () => {
      vi.doMock("./constants", () => mockConstants);

      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(new Error("AWS Delete Error")), // DeleteObjectsCommand fails
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return files
      const mockPaginator = listingPages({
        Contents: [{ Key: "test-file.txt" }],
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/test/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "uploads/test/",
        }
      );

      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: [{ Key: "test-file.txt" }],
        },
      });

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });
    });

    test("should handle pagination with multiple pages", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}), // DeleteObjectsCommand response
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return multiple pages
      const mockPaginator = listingPages(
        // First page
        {
          Contents: [{ Key: "page1/file1.jpg" }, { Key: "page1/file2.png" }],
        },
        // Second page
        {
          Contents: [{ Key: "page2/file3.gif" }, { Key: "page2/file4.pdf" }],
        }
      );

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/paginated/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "uploads/paginated/",
        }
      );

      // Should delete all objects from both pages
      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: [
            { Key: "page1/file1.jpg" },
            { Key: "page1/file2.png" },
            { Key: "page2/file3.gif" },
            { Key: "page2/file4.pdf" },
          ],
        },
      });

      expect(result.ok).toBe(true);
    });

    test("should handle batching when more than 1000 objects", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      // Create 1500 files to test batching
      const files = Array.from({ length: 1500 }, (_, i) => ({
        Key: `batch/file${(i + 1).toString()}.txt`,
      }));

      const mockS3Client = {
        send: vi
          .fn()
          .mockResolvedValueOnce({}) // First batch delete
          .mockResolvedValueOnce({}), // Second batch delete
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return large file set
      const mockPaginator = listingPages({
        Contents: files,
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("batch/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "batch/",
        }
      );

      // Should call DeleteObjectsCommand twice for batching
      expect(mockDeleteObjectsCommand).toHaveBeenCalledTimes(2);

      // First batch: 1000 objects
      expect(mockDeleteObjectsCommand).toHaveBeenNthCalledWith(1, {
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: files.slice(0, 1000),
        },
      });

      // Second batch: remaining 500 objects
      expect(mockDeleteObjectsCommand).toHaveBeenNthCalledWith(2, {
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: files.slice(1000, 1500),
        },
      });

      expect(result.ok).toBe(true);
    });

    test("should handle empty prefix", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("");

      expect(result).toEqual({ ok: false, error: { code: "invalid_input" } });
    });

    test("should handle root prefix", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("/");

      expect(result).toEqual({ ok: false, error: { code: "invalid_input" } });
    });

    test("should handle pagination with empty pages", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}), // DeleteObjectsCommand response
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return mixed pages (one with files, one empty)
      const mockPaginator = listingPages(
        // First page with files
        {
          Contents: [{ Key: "file1.txt" }],
        },
        // Second page empty
        {
          Contents: [], // Empty page
        }
      );

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("mixed/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "mixed/",
        }
      );

      // Should only delete the file from first page
      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: [{ Key: "file1.txt" }],
        },
      });

      expect(result.ok).toBe(true);
    });

    test("should handle files with undefined Key gracefully", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({}), // DeleteObjectsCommand response
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      // Mock paginator to return mixed valid and invalid keys
      const mockPaginator = listingPages({
        Contents: [
          { Key: "valid-file.txt" },
          { Key: undefined }, // Invalid key
          { Key: "another-valid-file.pdf" },
          {}, // Object without Key property
        ],
      });

      mockPaginateListObjectsV2.mockReturnValueOnce(mockPaginator);

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("mixed-keys/");

      expect(mockPaginateListObjectsV2).toHaveBeenCalledWith(
        { client: mockS3Client },
        {
          Bucket: mockConstants.S3_BUCKET_NAME,
          Prefix: "mixed-keys/",
        }
      );

      // Should only delete objects with valid keys
      expect(mockDeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Delete: {
          Objects: [{ Key: "valid-file.txt" }, { Key: "another-valid-file.pdf" }],
        },
      });

      expect(result.ok).toBe(true);
    });
  });

  // ENG-3721: an S3-compatible store (MinIO, RustFS) returns the object's Key and Resource in its error
  // body, and the AWS SDK copies them onto the exception. The key ends with the file name a respondent
  // chose, so none of it may reach a log.
  describe("never logs an object key", () => {
    const PLANTED = "jane-doe-passport-scan.pdf";
    const KEY = `ws1/private/${PLANTED}`;

    const providerError = () =>
      Object.assign(new Error("Access Denied."), {
        name: "AccessDenied",
        $metadata: { httpStatusCode: 403, requestId: "req-1" },
        Key: KEY,
        Resource: `/bucket/${KEY}`,
        BucketName: "bucket",
      });

    const loggedText = () => JSON.stringify([...mockLogger.error.mock.calls, ...mockLogger.warn.mock.calls]);

    const withFailingClient = (send: ReturnType<typeof vi.fn>) => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({ createS3Client: vi.fn(() => ({ send })) }));
    };

    test.each([
      ["deleteFile", (svc: typeof import("./service")) => svc.deleteFile(KEY)],
      ["getFileStream", (svc: typeof import("./service")) => svc.getFileStream(KEY)],
      [
        "getSignedDownloadUrl",
        (svc: typeof import("./service")) => {
          mockGetSignedUrl.mockRejectedValueOnce(providerError());
          return svc.getSignedDownloadUrl(KEY);
        },
      ],
      [
        "getSignedUploadUrl",
        (svc: typeof import("./service")) => {
          mockCreatePresignedPost.mockRejectedValueOnce(providerError());
          return svc.getSignedUploadUrl(PLANTED, "application/pdf", "ws1/private");
        },
      ],
    ])("%s", async (_name, call) => {
      withFailingClient(vi.fn().mockRejectedValue(providerError()));

      await call(await import("./service"));

      expect(mockLogger.error.mock.calls.length + mockLogger.warn.mock.calls.length).toBeGreaterThan(0);
      expect(loggedText()).toContain("AccessDenied");
      expect(loggedText()).toContain("req-1");
      expect(loggedText()).not.toContain(PLANTED);
    });

    test("deleteFilesByPrefix, a failed batch and a failed listing", async () => {
      withFailingClient(
        vi.fn().mockResolvedValueOnce({
          Errors: [{ Key: KEY, Code: "AccessDenied", Message: `Access denied: ${KEY}` }],
        })
      );
      mockPaginateListObjectsV2.mockReturnValueOnce(listingPages({ Contents: [{ Key: KEY }] }));
      const { deleteFilesByPrefix } = await import("./service");
      await deleteFilesByPrefix("ws1/private/");

      mockPaginateListObjectsV2.mockReturnValueOnce(failingListing(providerError()));
      await deleteFilesByPrefix("ws1/private/");

      expect(mockLogger.error).toHaveBeenCalledWith(
        { errorCodes: { AccessDenied: 1 } },
        "Some objects failed to delete"
      );
      expect(loggedText()).toContain("req-1");
      expect(loggedText()).not.toContain(PLANTED);
    });
  });
});
