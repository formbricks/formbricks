import { mockCreatePresignedPost, mockGetSignedUrl, mockLogger } from "./__mocks__/service-setup";
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mockGetObjectCommand = vi.mocked(GetObjectCommand);
const mockHeadObjectCommand = vi.mocked(HeadObjectCommand);

describe("service.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  const mockConstants = {
    S3_BUCKET_NAME: "test-bucket",
  };

  const mockMaxSize = 1024 * 1024 * 10; // 10MB

  describe("getSignedUploadUrl", () => {
    test("should create presigned upload URL", async () => {
      // Mock constants for non-cloud environment
      vi.doMock("./constants", () => mockConstants);

      // Mock createPresignedPost response
      const mockResponse = {
        fields: { key: "test-field" },
        url: "https://example.com",
      };

      mockCreatePresignedPost.mockResolvedValueOnce(mockResponse);

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test-file.jpg", "image/jpeg", "uploads/images", mockMaxSize);

      expect(mockCreatePresignedPost).toHaveBeenCalledWith(expect.any(Object), {
        Expires: 2 * 60,
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "uploads/images/test-file.jpg",
        Fields: {
          "Content-Type": "image/jpeg",
          success_action_status: "201",
        },
        Conditions: [["content-length-range", 0, mockMaxSize]],
      });

      expect(result).toEqual({
        ok: true,
        data: {
          signedUrl: mockResponse.url,
          presignedFields: mockResponse.fields,
        },
      });
    });

    test("should return error if bucket name is not set", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
        S3_BUCKET_NAME: undefined,
      }));

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test.txt", "text/plain", "text", mockMaxSize);

      expect(result).toEqual({ ok: false, error: { code: "s3_credentials_error" } });
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test.txt", "text/plain", "text", mockMaxSize);

      expect(result).toEqual({ ok: false, error: { code: "s3_client_error" } });
    });

    test("should handle createPresignedPost throwing an error", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => ({
          send: vi.fn(),
        })),
      }));

      mockCreatePresignedPost.mockRejectedValueOnce(new Error("AWS Error"));

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test.txt", "text/plain", "text", mockMaxSize);

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });
    });

    test("should create presigned upload URL without maxSize", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => ({
          send: vi.fn(),
        })),
      }));

      const mockResponse = {
        fields: { key: "test-field" },
        url: "https://example.com",
      };

      mockCreatePresignedPost.mockResolvedValueOnce(mockResponse);

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test-file.jpg", "image/jpeg", "uploads/images");

      expect(mockCreatePresignedPost).toHaveBeenCalledWith(expect.any(Object), {
        Expires: 2 * 60,
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "uploads/images/test-file.jpg",
        Fields: {
          "Content-Type": "image/jpeg",
          success_action_status: "201",
        },
        Conditions: [["content-length-range", 0, mockMaxSize]],
      });

      expect(result).toEqual({
        ok: true,
        data: {
          signedUrl: mockResponse.url,
          presignedFields: mockResponse.fields,
        },
      });
    });
  });

  describe("getSignedDownloadUrl", () => {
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

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("documents/important-file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "s3_credentials_error" } });
    });

    test("should create signed download URL", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi
          .fn()
          .mockResolvedValueOnce({}) // HeadObjectCommand response (file exists)
          .mockResolvedValueOnce({}), // Any other send calls
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const mockSignedUrl = "https://example.com/important-file.pdf?signature=abc123";
      mockGetSignedUrl.mockResolvedValueOnce(mockSignedUrl);

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("documents/important-file.pdf");

      expect(mockHeadObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "documents/important-file.pdf",
      });

      expect(mockGetObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "documents/important-file.pdf",
      });

      expect(mockGetSignedUrl).toHaveBeenCalledWith(
        expect.any(Object), // s3Client
        expect.any(Object), // GetObjectCommand instance
        { expiresIn: 60 * 30 } // 30 minutes
      );

      expect(result).toEqual({ ok: true, data: mockSignedUrl });
    });

    test("should handle different file keys", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const mockS3Client = {
        send: vi
          .fn()
          .mockResolvedValueOnce({}) // HeadObjectCommand response (file exists)
          .mockResolvedValueOnce({}), // Any other send calls
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      mockGetSignedUrl.mockResolvedValueOnce("https://example.com/nested/file.jpg");

      const { getSignedDownloadUrl } = await import("./service");

      await getSignedDownloadUrl("path/to/nested/file.jpg");

      expect(mockHeadObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "path/to/nested/file.jpg",
      });

      expect(mockGetObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "path/to/nested/file.jpg",
      });
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("test-file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "s3_client_error" } });
    });

    test("should handle getSignedUrl throwing an error", async () => {
      vi.doMock("./constants", () => mockConstants);

      const mockS3Client = {
        send: vi
          .fn()
          .mockResolvedValueOnce({}) // HeadObjectCommand response (file exists)
          .mockResolvedValueOnce({}), // Any other send calls
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      mockGetSignedUrl.mockRejectedValueOnce(new Error("AWS Error"));

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("test-file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });
    });

    test("should return file not found error when file does not exist", async () => {
      vi.doMock("./constants", () => mockConstants);

      const notFoundError = new Error("Not Found");
      notFoundError.name = "NotFound";

      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(notFoundError),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("non-existent-file.pdf");

      expect(mockHeadObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "non-existent-file.pdf",
      });

      expect(result).toEqual({ ok: false, error: { code: "file_not_found_error" } });
    });

    test("should return file not found error when S3 returns 404", async () => {
      vi.doMock("./constants", () => mockConstants);

      const notFoundError = {
        $metadata: { httpStatusCode: 404 },
      };

      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(notFoundError),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("another-non-existent-file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "file_not_found_error" } });
    });

    test("warns and still signs when head object fails with a non-404 error", async () => {
      vi.doMock("./constants", () => mockConstants);

      const transientError = Object.assign(new Error("temporary head failure"), {
        $metadata: { httpStatusCode: 500 },
      });
      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(transientError),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const mockSignedUrl = "https://example.com/recovered.pdf?signature=abc123";
      mockGetSignedUrl.mockResolvedValueOnce(mockSignedUrl);

      const { getSignedDownloadUrl } = await import("./service");

      const result = await getSignedDownloadUrl("documents/recovered.pdf");

      expect(result).toEqual({ ok: true, data: mockSignedUrl });

      expect(mockLogger.warn).toHaveBeenCalledWith(
        { error: { name: "Error", httpStatusCode: 500, requestId: undefined, attempts: undefined } },
        "HeadObject check failed; proceeding to sign download URL"
      );
    });
  });

  describe("getFileStream", () => {
    test("returns an s3 client error when the client is unavailable", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "s3_client_error" } });
    });

    test("returns a credentials error when the bucket name is missing", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
        S3_BUCKET_NAME: undefined,
      }));
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => ({
          send: vi.fn(),
        })),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "s3_credentials_error" } });
    });

    test("returns the streamed body and metadata when the file exists", async () => {
      vi.doMock("./constants", () => mockConstants);

      const stream = new ReadableStream<Uint8Array>();
      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({
          Body: {
            transformToWebStream: vi.fn(() => stream),
          },
          ContentLength: 42,
          ContentType: "application/pdf",
        }),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/file.pdf");

      expect(mockGetObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "responses/file.pdf",
      });
      expect(result).toEqual({
        ok: true,
        data: {
          body: stream,
          contentLength: 42,
          contentType: "application/pdf",
        },
      });
    });

    test("returns file not found when the object body is missing", async () => {
      vi.doMock("./constants", () => mockConstants);

      const mockS3Client = {
        send: vi.fn().mockResolvedValueOnce({
          Body: undefined,
        }),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/file.pdf");

      expect(result).toEqual({ ok: false, error: { code: "file_not_found_error" } });
    });

    test("returns file not found when S3 reports NoSuchKey", async () => {
      vi.doMock("./constants", () => mockConstants);

      const noSuchKeyError = new Error("missing object");
      noSuchKeyError.name = "NoSuchKey";
      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(noSuchKeyError),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/missing.pdf");

      expect(result).toEqual({ ok: false, error: { code: "file_not_found_error" } });
    });

    test("returns file not found when S3 reports NotFound", async () => {
      vi.doMock("./constants", () => mockConstants);

      const notFoundError = new Error("not found");
      notFoundError.name = "NotFound";
      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(notFoundError),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/missing.pdf");

      expect(result).toEqual({ ok: false, error: { code: "file_not_found_error" } });
    });

    test("returns file not found when S3 error carries a 404 status code", async () => {
      vi.doMock("./constants", () => mockConstants);

      const s3Error = Object.assign(new Error("not found"), {
        $metadata: { httpStatusCode: 404 },
      });
      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(s3Error),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/missing.pdf");

      expect(result).toEqual({ ok: false, error: { code: "file_not_found_error" } });
    });

    test("logs and returns unknown when streaming fails unexpectedly", async () => {
      vi.doMock("./constants", () => mockConstants);

      // What a real S3Client throws when the store is down: the retry middleware adds $metadata.
      const s3Error = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9000"), {
        code: "ECONNREFUSED",
        $metadata: { attempts: 1, totalRetryDelay: 0 },
      });
      const mockS3Client = {
        send: vi.fn().mockRejectedValueOnce(s3Error),
      };

      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => mockS3Client),
      }));

      const { getFileStream } = await import("./service");

      const result = await getFileStream("responses/error.pdf");

      expect(result).toEqual({ ok: false, error: { code: "unknown" } });

      expect(mockLogger.error).toHaveBeenCalledWith(
        {
          error: {
            name: "Error",
            code: "ECONNREFUSED",
            attempts: 1,
            message: "connect ECONNREFUSED 127.0.0.1:9000",
          },
        },
        "Failed to get file stream"
      );
    });
  });

  describe("getSignedDownloadUrl options", () => {
    test("signs the requested expiry and content disposition into the URL", async () => {
      vi.doMock("./constants", () => ({ ...mockConstants }));
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => ({ send: vi.fn().mockResolvedValue({}) })),
      }));
      mockGetSignedUrl.mockResolvedValueOnce("https://example.com/export.zip?signature=abc");

      const { getSignedDownloadUrl } = await import("./service");
      const result = await getSignedDownloadUrl("ws/private/surveys/s/exports/e.zip", {
        expiresIn: 6 * 60 * 60,
        responseContentDisposition: 'attachment; filename="s-attachments.zip"',
      });

      expect(result).toEqual({ ok: true, data: "https://example.com/export.zip?signature=abc" });
      expect(mockGetObjectCommand).toHaveBeenCalledWith({
        Bucket: mockConstants.S3_BUCKET_NAME,
        Key: "ws/private/surveys/s/exports/e.zip",
        ResponseContentDisposition: 'attachment; filename="s-attachments.zip"',
      });
      expect(mockGetSignedUrl).toHaveBeenCalledWith(expect.any(Object), expect.any(Object), {
        expiresIn: 6 * 60 * 60,
      });
    });
  });
});
