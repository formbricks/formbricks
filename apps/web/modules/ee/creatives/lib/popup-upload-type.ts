import "server-only";
import { StorageErrorCode } from "@formbricks/storage";
import { IMAGE_SIGNATURE_BYTES, isImageOfItsExtension } from "@/modules/storage/image-type";
import { getFileStreamForDownload } from "@/modules/storage/service";
import { parseStorageFileUrl } from "@/modules/storage/utils";
import type { TCreativeState } from "./creative";
import type { TCheckedUploads } from "./creative-references";
import { POPUP_MAX_IMAGE_SIZE_MB } from "./popup-limits";
import { getInstanceOrigins, isWorkspaceUploadUrl } from "./popup-uploads";
import { getAddedPopupUploads } from "./popup-write-rules";

/**
 * The type of a Pop-up's Image or Section photo, read from the file's bytes. An upload goes from the
 * browser straight to storage on a signed URL, so the server never sees it arrive; it reads the first
 * bytes back when a write first shows the file, before the write's transaction, and refuses one that is
 * not a PNG, JPEG, WebP or GIF of the type its name says, or one over 5 MB (its size comes with the read,
 * so a file uploaded another way than the editor's, under a larger limit, is refused too). Storage serves
 * every file with the type its extension names (and `nosniff`), so the type check is defence in depth: a
 * file that lies about its type is refused rather than served as a broken image.
 */

/** The largest file a Pop-up shows, as the editor's file input allows it. */
const POPUP_MAX_IMAGE_BYTES = POPUP_MAX_IMAGE_SIZE_MB * 1024 * 1024;

/** How long one file's first bytes may take to read before the write gives up (502 to the caller). */
const UPLOAD_READ_TIMEOUT_MS = 2000;
/** Files read at once: a Pop-up can add up to 110, and each read holds a storage connection. */
const UPLOAD_READ_CONCURRENCY = 4;

/** Storage could not be asked about a file (failing, or too slow): the write fails, nothing is refused. */
export class PopupUploadReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PopupUploadReadError";
  }
}

/**
 * The file's first bytes, `"tooLarge"` for a file over the limit (nothing more is read), or `null` when
 * there is no such file. Throws when storage can't answer.
 */
const readFileHead = async (url: string, signal: AbortSignal): Promise<Uint8Array | "tooLarge" | null> => {
  const file = parseStorageFileUrl(url);
  if (!file) return null;
  let fileName: string;
  try {
    // The URL carries the name encoded once, as the storage route decodes it before reading.
    fileName = decodeURIComponent(file.fileName);
  } catch {
    return null;
  }
  const stream = await getFileStreamForDownload(fileName, file.storageId, file.accessType);
  if (!stream.ok) {
    if (stream.error.code === StorageErrorCode.FileNotFoundError) return null;
    throw new PopupUploadReadError(`Storage could not read the upload (${stream.error.code})`);
  }
  const reader = stream.data.body.getReader();
  if (stream.data.contentLength > POPUP_MAX_IMAGE_BYTES) {
    await reader.cancel().catch(() => undefined);
    return "tooLarge";
  }
  const onAbort = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", onAbort, { once: true });
  const head = new Uint8Array(IMAGE_SIGNATURE_BYTES);
  let length = 0;
  try {
    while (length < IMAGE_SIGNATURE_BYTES) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new PopupUploadReadError("Reading the upload timed out");
      if (done) break;
      const part = value.subarray(0, IMAGE_SIGNATURE_BYTES - length);
      head.set(part, length);
      length += part.length;
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    // Only the head is needed: the rest of the object is never downloaded.
    await reader.cancel().catch(() => undefined);
  }
  return head.subarray(0, length);
};

/** What reading an upload's first bytes found. */
type TUploadVerdict = "image" | "missing" | "wrongType" | "tooLarge";

/** Whether the upload is an image of its extension's type, or missing from storage. */
const readUploadVerdict = async (url: string): Promise<TUploadVerdict> => {
  const signal = AbortSignal.timeout(UPLOAD_READ_TIMEOUT_MS);
  const timedOut = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new PopupUploadReadError("Reading the upload timed out")), {
      once: true,
    });
  });
  const head = await Promise.race([readFileHead(url, signal), timedOut]);
  if (head === null) return "missing";
  if (head === "tooLarge") return head;
  // The name as the file was read: `readFileHead` already decoded it once without failing.
  const fileName = decodeURIComponent(parseStorageFileUrl(url)?.fileName ?? "");
  return isImageOfItsExtension(head, fileName) ? "image" : "wrongType";
};

/** Runs `task` over `items`, at most `limit` at a time, keeping their order. */
const mapWithConcurrency = async <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

/**
 * Reads the files a write adds to a Pop-up (against `previous`, the creative as last read), before the
 * write's transaction. Only this workspace's own uploads are read: any other URL is refused by the write
 * rules without a read. Returns the URLs it read and the `invalid_params` names of those that are not an
 * image of their type, of those over 5 MB, and of those storage has no file for, for the write to refuse with its other
 * reference problems. Throws `PopupUploadReadError` when storage can't answer.
 */
export const checkAddedPopupUploads = async (
  state: TCreativeState,
  previous: TCreativeState | null,
  workspaceId: string
): Promise<TCheckedUploads> => {
  const origins = getInstanceOrigins();
  const uploads = getAddedPopupUploads(state, previous).filter(({ url }) =>
    isWorkspaceUploadUrl(url, workspaceId, origins)
  );
  const urls = [...new Set(uploads.map(({ url }) => url))];
  const verdicts = await mapWithConcurrency(urls, UPLOAD_READ_CONCURRENCY, readUploadVerdict);
  const verdictOf = new Map(urls.map((url, index) => [url, verdicts[index]]));
  const paramsWith = (verdict: TUploadVerdict): string[] =>
    uploads.filter(({ url }) => verdictOf.get(url) === verdict).map(({ path }) => path);
  return {
    urls: new Set(urls),
    wrongTypeParams: paramsWith("wrongType"),
    missingParams: paramsWith("missing"),
    tooLargeParams: paramsWith("tooLarge"),
  };
};
