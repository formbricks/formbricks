import {
  PHOTO_MAX_LONG_EDGE,
  PHOTO_MAX_MEGAPIXELS,
  PHOTO_MAX_PIXELS,
  PHOTO_MAX_SOURCE_BYTES,
  PHOTO_MAX_SOURCE_MB,
} from "@formbricks/types/photo-limits";
import { type TAllowedFileExtension } from "@formbricks/types/storage";
import { getFileExtension, isDomException, isFileTypeAllowed } from "@/lib/utils";
import { readImageSize } from "./image-header";

// The rest of the size profile (ENG-8295); the long edge and the limits are in @formbricks/types/photo-limits.
export const PHOTO_JPEG_QUALITY = 0.9;
export const PHOTO_TIMEOUT_MS = 10_000;
// Enough for the JPEG Exif and frame headers or the HEIC `meta` box, which come before the pixels.
const HEADER_BYTES = 512 * 1024;

/** What the worker gets: the photo and the size to draw it at. */
export interface TShrinkRequest {
  file: Blob;
  width: number;
  height: number;
  quality: number;
}

/** What the worker answers: the encoded photo, or why it could not make one. */
export type TShrinkResult = { blob: Blob } | { error: string };

export interface TPhotoWorkerEvents {
  onResult: (result: TShrinkResult) => void;
  /** The worker could not run at all, e.g. a strict `worker-src` blocked it. */
  onFailure: () => void;
}

export interface TPhotoWorker {
  post: (request: TShrinkRequest) => void;
  terminate: () => void;
}

/** Starts a worker, or throws when the page doesn't allow one. */
export type TCreatePhotoWorker = (events: TPhotoWorkerEvents) => TPhotoWorker;

const JPEG_EXTENSIONS = new Set(["jpg", "jpeg"]);
// Turned into JPEG, so only where the question takes JPEG files. HEIF is not an allowed upload type.
const CONVERTIBLE_EXTENSIONS = new Set(["heic", "webp"]);

/**
 * The name the optimized photo uploads under. A JPEG keeps its own name. Anything else becomes `.jpg`,
 * or `.jpeg` when the question takes only that spelling, so the server's extension check still passes.
 */
const outputName = (name: string, allowed?: readonly TAllowedFileExtension[]): string | null => {
  const extension = getFileExtension(name);
  if (!extension) return null;
  if (JPEG_EXTENSIONS.has(extension)) return name;
  if (!CONVERTIBLE_EXTENSIONS.has(extension)) return null;
  const jpgAllowed = isFileTypeAllowed("photo.jpg", allowed);
  if (!jpgAllowed && !isFileTypeAllowed("photo.jpeg", allowed)) return null;
  return `${name.slice(0, name.length - extension.length)}${jpgAllowed ? "jpg" : "jpeg"}`;
};

type TRunOutcome = TShrinkResult | "blocked" | "timeout" | "unsent";

/**
 * One worker for a batch, one photo at a time. A worker that can't start or fires an `error` event
 * means the page blocks workers, so the rest of the batch skips it. A photo that runs past the timeout
 * gets its worker terminated, and the next photo starts a fresh one.
 */
const createWorkerSession = (createWorker: TCreatePhotoWorker) => {
  let worker: TPhotoWorker | null = null;
  let blocked = false;
  let settle: ((outcome: TRunOutcome) => void) | null = null;

  const stop = (): void => {
    worker?.terminate();
    worker = null;
  };

  const start = (): TPhotoWorker | null => {
    try {
      const started: TPhotoWorker = createWorker({
        // Answers from a worker already replaced (after a timeout) are ignored.
        onResult: (result) => {
          if (worker === started) settle?.(result);
        },
        onFailure: () => {
          if (worker !== started) return;
          blocked = true;
          stop();
          settle?.("blocked");
        },
      });
      return started;
    } catch (error) {
      // A page whose CSP blocks the worker throws a SecurityError.
      if (!isDomException(error)) throw error;
      blocked = true;
      return null;
    }
  };

  const run = (request: TShrinkRequest): Promise<TRunOutcome> =>
    new Promise((resolve) => {
      worker ??= blocked ? null : start();
      if (!worker) {
        resolve("blocked");
        return;
      }
      const timer = setTimeout(() => {
        stop();
        settle?.("timeout");
      }, PHOTO_TIMEOUT_MS);
      settle = (outcome) => {
        clearTimeout(timer);
        settle = null;
        resolve(outcome);
      };
      try {
        worker.post(request);
      } catch (error) {
        // A file the browser can't copy to the worker throws a DataCloneError.
        if (!isDomException(error)) throw error;
        settle("unsent");
      }
    });

  return { run, stop };
};

// The file name stays out: the host page's console and error tools are not the respondent's.
const skip = (file: File, reason: string): File => {
  console.warn(`[Formbricks] A photo uploads as it is, not optimized: ${reason}`);
  return file;
};

const optimizeOne = async (
  file: File,
  name: string,
  run: (request: TShrinkRequest) => Promise<TRunOutcome>
): Promise<File> => {
  if (file.size > PHOTO_MAX_SOURCE_BYTES) return skip(file, `larger than ${PHOTO_MAX_SOURCE_MB} MB`);
  // Reading can fail, for example when the picked file was moved or a native pick lost access to it.
  const header = await file
    .slice(0, HEADER_BYTES)
    .arrayBuffer()
    .catch((error: unknown) => {
      if (isDomException(error)) return null;
      throw error;
    });
  if (!header) return skip(file, "file unreadable");
  const size = readImageSize(new Uint8Array(header));
  if (!size) return skip(file, "image header unreadable");
  if (size.width * size.height > PHOTO_MAX_PIXELS) {
    return skip(file, `more than ${PHOTO_MAX_MEGAPIXELS} megapixels`);
  }

  // Never scale up: a photo already within the long edge is re-encoded at its own size.
  const scale = Math.min(1, PHOTO_MAX_LONG_EDGE / Math.max(size.width, size.height));
  const outcome = await run({
    file,
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
    quality: PHOTO_JPEG_QUALITY,
  });

  if (outcome === "blocked") return skip(file, "worker blocked");
  if (outcome === "timeout") return skip(file, `took longer than ${PHOTO_TIMEOUT_MS / 1000} s`);
  if (outcome === "unsent") return skip(file, "the photo could not be sent to the worker");
  // Not the worker's own message: it can carry browser detail, and the reason is enough to debug.
  if ("error" in outcome) return skip(file, "the browser could not decode or encode it");
  if (outcome.blob.type !== "image/jpeg") return skip(file, "result is not a JPEG");
  if (outcome.blob.size === 0 || outcome.blob.size >= file.size) return skip(file, "result is not smaller");
  return new File([outcome.blob], name, { type: "image/jpeg", lastModified: file.lastModified });
};

/**
 * The photo optimization rules (ENG-6863), in order, for the files a respondent picked. Each file comes
 * back optimized or as the original: files that aren't photos untouched, failures with a console
 * warning only. Files keep their order.
 */
export const optimizePhotos = async (
  files: readonly File[],
  allowedFileExtensions: readonly TAllowedFileExtension[] | undefined,
  createWorker: TCreatePhotoWorker
): Promise<File[]> => {
  const session = createWorkerSession(createWorker);
  const results: File[] = [];
  try {
    for (const file of files) {
      const name = outputName(file.name, allowedFileExtensions);
      // One at a time on purpose: a phone decoding several photos at once runs out of memory.
      results.push(name ? await optimizeOne(file, name, session.run) : file);
    }
  } finally {
    session.stop();
  }
  return results;
};
