import { isPhotoFileName } from "@formbricks/types/photo-optimization";
import { PHOTO_LIMITS, type PhotoErrorCode, PhotoOptimizationError } from "./limits";

declare const __FB_PHOTO_WORKER_FILE__: string;
declare const __FB_HEIC_DECODER_FILE__: string;
let assetBaseUrl: string | undefined;
let queue: Promise<void> = Promise.resolve();
let pendingFiles = 0;
let pendingBytes = 0;

/** Absolute URLs also work in mobile WebViews whose document base is about:blank. */
export const setPhotoAssetBaseUrl = (appUrl: string | undefined): void => {
  assetBaseUrl = appUrl ? `${appUrl.replace(/\/$/, "")}/js/` : undefined;
};

const processInWorker = (file: File, maxBytes: number, signal?: AbortSignal): Promise<File> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PhotoOptimizationError("invalid"));
      return;
    }
    if (!assetBaseUrl || typeof Worker === "undefined" || typeof __FB_PHOTO_WORKER_FILE__ === "undefined") {
      reject(new PhotoOptimizationError("unsupported"));
      return;
    }
    const workerUrl = new URL(__FB_PHOTO_WORKER_FILE__, assetBaseUrl).href;
    const decoderUrl = new URL(__FB_HEIC_DECODER_FILE__, assetBaseUrl).href;
    // A classic Blob worker can import our asset from another origin without adopting host globals.
    const bootstrapUrl = URL.createObjectURL(
      new Blob(
        [
          `Object.defineProperty(globalThis, "__FB_PHOTO_DECODER_URL__", { value: ${JSON.stringify(decoderUrl)} });\nimportScripts(${JSON.stringify(workerUrl)});`,
        ],
        { type: "text/javascript" }
      )
    );
    let worker: Worker;
    try {
      worker = new Worker(bootstrapUrl);
    } catch {
      URL.revokeObjectURL(bootstrapUrl);
      reject(new PhotoOptimizationError("unsupported"));
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(bootstrapUrl);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      finish();
      reject(new PhotoOptimizationError("invalid"));
    };
    const timer = setTimeout(() => {
      finish();
      reject(new PhotoOptimizationError("timeout"));
    }, PHOTO_LIMITS.timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    worker.onerror = () => {
      finish();
      reject(new PhotoOptimizationError("unsupported"));
    };
    worker.onmessage = (event: MessageEvent<{ blob?: Blob; error?: PhotoErrorCode }>) => {
      finish();
      const { blob, error } = event.data;
      if (error || !(blob instanceof Blob) || !["image/jpeg", "image/png"].includes(blob.type)) {
        reject(new PhotoOptimizationError(error ?? "invalid"));
        return;
      }
      const name = `${file.name.replace(/\.[^.]*$/, "")}.${blob.type === "image/png" ? "png" : "jpg"}`;
      resolve(new File([blob], name, { type: blob.type, lastModified: file.lastModified }));
    };
    worker.postMessage({ file, maxBytes });
  });

/** One active worker across questions; queued Files remain Blobs rather than decoded pixel arrays. */
export const preparePhoto = (file: File, maxSizeInMB?: number, signal?: AbortSignal): Promise<File> => {
  if (!isPhotoFileName(file.name)) return Promise.resolve(file);
  if (
    file.size > PHOTO_LIMITS.sourceBytes ||
    pendingFiles >= PHOTO_LIMITS.pendingFiles ||
    pendingBytes + file.size > PHOTO_LIMITS.pendingBytes
  ) {
    return Promise.reject(new PhotoOptimizationError("source_limit"));
  }
  const maxBytes = maxSizeInMB ? maxSizeInMB * 1024 * 1024 : PHOTO_LIMITS.outputBytes;
  pendingFiles++;
  pendingBytes += file.size;
  const result = queue.then(() => processInWorker(file, maxBytes, signal));
  queue = result.then(
    () => undefined,
    () => undefined
  );
  return result.finally(() => {
    pendingFiles--;
    pendingBytes -= file.size;
  });
};
