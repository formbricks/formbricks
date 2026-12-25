import {
  DeleteObjectsCommand,
  type ListObjectsV2CommandOutput,
  paginateListObjectsV2,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { vi } from "vitest";

export type Paginator<T> = AsyncGenerator<T, undefined, unknown>;

// A real async generator, so each mock is a Paginator by type rather than through an `unknown` cast.
// eslint-disable-next-line typescript/require-await -- a Paginator is async by contract; the pages are fixtures
export async function* listingPages(
  ...pages: Pick<ListObjectsV2CommandOutput, "Contents">[]
): Paginator<ListObjectsV2CommandOutput> {
  for (const page of pages) {
    yield { $metadata: {}, ...page };
  }
  return undefined;
}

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
vi.mock("../client", () => ({
  createS3Client: vi.fn(() => ({
    send: vi.fn(),
  })),
}));
export const mockDeleteObjectsCommand = vi.mocked(DeleteObjectsCommand);
export const mockPaginateListObjectsV2 = vi.mocked(paginateListObjectsV2);
export const mockCreatePresignedPost = vi.mocked(createPresignedPost);
export const mockGetSignedUrl = vi.mocked(getSignedUrl);

export { mockLogger, mockUpload };
