/** v1 resource budgets. Keep all work, including the queue and metadata parsing, bounded. */
export const PHOTO_LIMITS = {
  sourceBytes: 32 * 1024 * 1024,
  pixels: 64_000_000,
  dimension: 32_768,
  metadataBytes: 1024 * 1024,
  metadataBlocks: 64,
  tiffHeaderScanBytes: 64,
  captureTagBytes: 32,
  captureIfds: 2,
  containerDepth: 8,
  heicBrandBytes: 4096,
  containerEntries: 4096,
  pendingFiles: 25,
  pendingBytes: 256 * 1024 * 1024,
  outputBytes: 32 * 1024 * 1024,
  timeoutMs: 30_000,
  uploadTimeoutMs: 5 * 60_000,
  longEdge: 2560,
  jpegQuality: 0.9,
} as const;

export type PhotoErrorCode = "unsupported" | "invalid" | "source_limit" | "output_limit" | "timeout";

export class PhotoOptimizationError extends Error {
  constructor(readonly code: PhotoErrorCode) {
    super(code);
    this.name = "PhotoOptimizationError";
  }
}

export const checkPhotoDimensions = (width: number, height: number): void => {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new PhotoOptimizationError("invalid");
  }
  if (
    width > PHOTO_LIMITS.dimension ||
    height > PHOTO_LIMITS.dimension ||
    width * height > PHOTO_LIMITS.pixels
  ) {
    throw new PhotoOptimizationError("source_limit");
  }
};

export const getPhotoOutputSize = (width: number, height: number): { width: number; height: number } => {
  checkPhotoDimensions(width, height);
  const scale = Math.min(1, PHOTO_LIMITS.longEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};
