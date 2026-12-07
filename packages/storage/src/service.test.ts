import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  type ListObjectsV2CommandOutput,
  paginateListObjectsV2,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Paginator<T> = AsyncGenerator<T, undefined, unknown>;
const mockLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

// Mock AWS SDK modules
vi.mock("@aws-sdk/client-s3", () => ({
  DeleteObjectCommand: vi.fn(),
  DeleteObjectsCommand: vi.fn(),
  GetObjectCommand: vi.fn(),
  HeadObjectCommand: vi.fn(),
  paginateListObjectsV2: vi.fn(),
}));

vi.mock("@aws-sdk/s3-presigned-post", () => ({
  createPresignedPost: vi.fn(),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(),
}));

const mockUpload = vi.hoisted(() => ({
  instances: [] as { params: Record<string, unknown>; options: Record<string, unknown> }[],
  done: vi.fn(),
  abort: vi.fn(),
}));

vi.mock("@aws-sdk/lib-storage", () => ({
  Upload: vi.fn(function Upload(this: unknown, options: Record<string, unknown>) {
    mockUpload.instances.push({ params: options.params as Record<string, unknown>, options });
    return { done: mockUpload.done, abort: mockUpload.abort };
  }),
}));

vi.mock("@formbricks/logger", () => ({
  logger: mockLogger,
}));

// Mock client module
vi.mock("./client", () => ({
  createS3Client: vi.fn(() => ({
    send: vi.fn(),
  })),
}));

const mockDeleteObjectCommand = vi.mocked(DeleteObjectCommand);
const mockDeleteObjectsCommand = vi.mocked(DeleteObjectsCommand);
const mockGetObjectCommand = vi.mocked(GetObjectCommand);
const mockHeadObjectCommand = vi.mocked(HeadObjectCommand);
const mockPaginateListObjectsV2 = vi.mocked(paginateListObjectsV2);
const mockCreatePresignedPost = vi.mocked(createPresignedPost);
const mockGetSignedUrl = vi.mocked(getSignedUrl);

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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toEqual({
          signedUrl: mockResponse.url,
          presignedFields: mockResponse.fields,
        });
      }
    });

    test("should return error if bucket name is not set", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
        S3_BUCKET_NAME: undefined,
      }));

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test.txt", "text/plain", "text", mockMaxSize);

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_credentials_error");
      }
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { getSignedUploadUrl } = await import("./service");

      const result = await getSignedUploadUrl("test.txt", "text/plain", "text", mockMaxSize);

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_client_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("unknown");
      }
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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toEqual({
          signedUrl: mockResponse.url,
          presignedFields: mockResponse.fields,
        });
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_credentials_error");
      }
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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBe(mockSignedUrl);
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_client_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("unknown");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("file_not_found_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("file_not_found_error");
      }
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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBe(mockSignedUrl);
      }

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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_client_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_credentials_error");
      }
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
      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toEqual({
          body: stream,
          contentLength: 42,
          contentType: "application/pdf",
        });
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("file_not_found_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("file_not_found_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("file_not_found_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("file_not_found_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("unknown");
      }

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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_credentials_error");
      }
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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBeUndefined();
      }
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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBeUndefined();
      }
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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBeUndefined();
      }
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { deleteFile } = await import("./service");

      const result = await deleteFile("test-file.txt");

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_client_error");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("unknown");
      }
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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_credentials_error");
      }
    });

    test("should return error if s3Client is null", async () => {
      vi.doMock("./constants", () => mockConstants);
      vi.doMock("./client", () => ({
        createS3Client: vi.fn(() => undefined),
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("uploads/images/");

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("s3_client_error");
      }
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

      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: [{ Key: "uploads/ok-1.txt" }, { Key: "uploads/ok-2.txt" }, { Key: "uploads/fail.txt" }],
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield { Contents: [{ Key: "ws/public/logo.png" }, { Key: "ws/public/other.png" }] };
          yield { Contents: [{ Key: "ws/private/answer.pdf" }] };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield { Contents: [{ Key: "ws/public/logo.png" }] };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: [
              { Key: "uploads/images/file1.jpg" },
              { Key: "uploads/images/file2.png" },
              { Key: "uploads/images/subfolder/file3.gif" },
            ],
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBeUndefined();
      }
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: undefined, // No files found
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBeUndefined();
      }
    });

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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: [], // Empty array
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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

      expect(result.ok).toBe(true);

      if (result.ok) {
        expect(result.data).toBeUndefined();
      }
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: [{ Key: "surveys/123/responses/response1.json" }],
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("unknown");
      }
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: [{ Key: "test-file.txt" }],
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("unknown");
      }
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          // First page
          yield {
            Contents: [{ Key: "page1/file1.jpg" }, { Key: "page1/file2.png" }],
          };
          // Second page
          yield {
            Contents: [{ Key: "page2/file3.gif" }, { Key: "page2/file4.pdf" }],
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: files,
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("invalid_input");
      }
    });

    test("should handle root prefix", async () => {
      vi.doMock("./constants", () => ({
        ...mockConstants,
      }));

      const { deleteFilesByPrefix } = await import("./service");

      const result = await deleteFilesByPrefix("/");

      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.code).toBe("invalid_input");
      }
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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          // First page with files
          yield {
            Contents: [{ Key: "file1.txt" }],
          };
          // Second page empty
          yield {
            Contents: [], // Empty page
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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
      const mockPaginator = {
        *[Symbol.asyncIterator]() {
          yield {
            Contents: [
              { Key: "valid-file.txt" },
              { Key: undefined }, // Invalid key
              { Key: "another-valid-file.pdf" },
              {}, // Object without Key property
            ],
          };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>;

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
      mockPaginateListObjectsV2.mockReturnValueOnce({
        *[Symbol.asyncIterator]() {
          yield { Contents: [{ Key: KEY }] };
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>);
      const { deleteFilesByPrefix } = await import("./service");
      await deleteFilesByPrefix("ws1/private/");

      mockPaginateListObjectsV2.mockReturnValueOnce({
        // eslint-disable-next-line require-yield -- the listing fails before it yields a page
        *[Symbol.asyncIterator]() {
          throw providerError();
        },
      } as unknown as Paginator<ListObjectsV2CommandOutput>);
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
