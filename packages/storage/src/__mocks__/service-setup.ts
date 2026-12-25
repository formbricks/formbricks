import {
  type DeleteObjectCommand,
  DeleteObjectsCommand,
  type DeleteObjectsCommandOutput,
  type GetObjectCommand,
  type GetObjectCommandOutput,
  type HeadObjectCommand,
  type ListObjectsV2CommandOutput,
  paginateListObjectsV2,
} from "@aws-sdk/client-s3";
import type { Upload } from "@aws-sdk/lib-storage";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { beforeEach, vi } from "vitest";
import type { logger } from "@formbricks/logger";
import type { createS3Client } from "../client";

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
  debug: vi.fn<typeof logger.debug>(),
  error: vi.fn<typeof logger.error>(),
  info: vi.fn<typeof logger.info>(),
  warn: vi.fn<typeof logger.warn>(),
}));

// Mock AWS SDK modules
vi.mock("@aws-sdk/client-s3", () => ({
  DeleteObjectCommand: vi.fn<typeof DeleteObjectCommand>(),
  DeleteObjectsCommand: vi.fn<typeof DeleteObjectsCommand>(),
  GetObjectCommand: vi.fn<typeof GetObjectCommand>(),
  HeadObjectCommand: vi.fn<typeof HeadObjectCommand>(),
  paginateListObjectsV2: vi.fn<typeof paginateListObjectsV2>(),
}));

vi.mock("@aws-sdk/s3-presigned-post", () => ({
  createPresignedPost: vi.fn<typeof createPresignedPost>(),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn<typeof getSignedUrl>(),
}));

type UploadOptions = ConstructorParameters<typeof Upload>[0];

const mockUpload = vi.hoisted(() => ({
  instances: [] as UploadOptions[],
  done: vi.fn<Upload["done"]>(),
  abort: vi.fn<Upload["abort"]>(),
}));

vi.mock("@aws-sdk/lib-storage", () => ({
  Upload: class {
    done = mockUpload.done;
    abort = mockUpload.abort;

    constructor(options: UploadOptions) {
      mockUpload.instances.push(options);
    }
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: mockLogger,
}));

// S3Client.send also has callback overloads. Model the promise calls and response fields the service uses.
type Command = DeleteObjectCommand | DeleteObjectsCommand | GetObjectCommand | HeadObjectCommand;
type S3Response = Pick<DeleteObjectsCommandOutput, "Deleted" | "Errors"> &
  Pick<GetObjectCommandOutput, "ContentLength" | "ContentType"> & {
    Body?: Pick<NonNullable<GetObjectCommandOutput["Body"]>, "transformToWebStream">;
  };

const mockS3Client = vi.hoisted(() => ({
  send: vi.fn<(command: Command) => Promise<S3Response>>(),
}));

const mockCreateS3Client = vi.hoisted(() =>
  vi.fn<(...args: Parameters<typeof createS3Client>) => typeof mockS3Client | undefined>(() => mockS3Client)
);

vi.mock("../client", () => ({ createS3Client: mockCreateS3Client }));

beforeEach(() => {
  mockS3Client.send.mockReset();
  mockCreateS3Client.mockReset();
});

export const mockDeleteObjectsCommand = vi.mocked(DeleteObjectsCommand);
export const mockPaginateListObjectsV2 = vi.mocked(paginateListObjectsV2);
export const mockCreatePresignedPost = vi.mocked(createPresignedPost);
export const mockGetSignedUrl = vi.mocked(getSignedUrl);

export { mockCreateS3Client, mockLogger, mockS3Client, mockUpload };
