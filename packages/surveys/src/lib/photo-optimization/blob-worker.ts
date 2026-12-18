import type { TAllowedFileExtension } from "@formbricks/types/storage";
import { type TCreatePhotoWorker, type TShrinkResult, optimizePhotos } from "./optimize-photos";

/**
 * The worker's whole script, kept as a string so it ships inside the survey bundle and no extra file
 * is loaded. Plain ES2017 that no build step rewrites. It decodes straight to the target size (so a
 * big photo never becomes a full-size bitmap), applies the Exif orientation, and encodes a JPEG,
 * which drops all metadata. Any failure is posted back as `{ error }`.
 */
export const PHOTO_WORKER_SOURCE = `self.onmessage = async (event) => {
  const { file, width, height, quality } = event.data;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "high",
    });
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d canvas context");
    context.drawImage(bitmap, 0, 0, width, height);
    self.postMessage({ blob: await canvas.convertToBlob({ type: "image/jpeg", quality }) });
  } catch (error) {
    self.postMessage({ error: (error && error.message) || String(error) });
  } finally {
    if (bitmap) bitmap.close();
  }
};`;

/**
 * The browser side of the photo worker: a Worker started from a Blob URL of the script above. A strict
 * `worker-src` makes the constructor throw or fires an `error` event; both reach the optimizer, which
 * uploads the original.
 */
export const createBlobPhotoWorker: TCreatePhotoWorker = ({ onResult, onFailure }) => {
  const url = URL.createObjectURL(new Blob([PHOTO_WORKER_SOURCE], { type: "text/javascript" }));
  let worker: Worker;
  try {
    worker = new Worker(url);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  worker.onmessage = (event: MessageEvent<TShrinkResult>) => onResult(event.data);
  worker.onerror = (event) => {
    // Handled here: keeps the blocked worker out of the page's error reporting.
    event.preventDefault();
    onFailure();
  };
  return {
    post: (request) => worker.postMessage(request),
    terminate: () => {
      worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
};

/** The photo optimization rules with the real browser worker: what the File Upload element runs. */
export const optimizePhotosInWorker = (
  files: readonly File[],
  allowedFileExtensions: readonly TAllowedFileExtension[] | undefined
): Promise<File[]> => optimizePhotos(files, allowedFileExtensions, createBlobPhotoWorker);
