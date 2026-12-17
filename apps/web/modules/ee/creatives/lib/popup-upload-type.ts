import "server-only";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { IMAGE_SIGNATURE_BYTES, isImageOfItsExtension } from "@/modules/storage/image-type";
import { getFileStreamForDownload } from "@/modules/storage/service";
import { parseStorageFileUrl } from "@/modules/storage/utils";

/**
 * The type of a Pop-up's Image or Section photo, read from the file's bytes. An upload goes from the
 * browser straight to storage on a signed URL, so the server never sees it arrive; it reads the first
 * bytes back when a save first shows the file, and refuses one that is not a PNG, JPEG, WebP or GIF of
 * the type its name says (the type storage serves it with).
 */

/** The file's first bytes, or `null` when it can't be read (missing, or storage failing). */
const readFileHead = async (url: string): Promise<Uint8Array | null> => {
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
  if (!stream.ok) return null;
  const reader = stream.data.body.getReader();
  const head = new Uint8Array(IMAGE_SIGNATURE_BYTES);
  let length = 0;
  try {
    while (length < IMAGE_SIGNATURE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, IMAGE_SIGNATURE_BYTES - length);
      head.set(part, length);
      length += part.length;
    }
  } finally {
    // Only the head is needed: the rest of the object is never downloaded.
    await reader.cancel().catch(() => undefined);
  }
  return head.subarray(0, length);
};

/**
 * The `invalid_params` names of the uploads whose bytes are not an image of their extension's type. A file
 * that can't be read is refused too: nothing would show for it.
 */
export const findUploadsOfWrongType = async (
  uploads: readonly { path: string; url: string }[]
): Promise<string[]> => {
  const verdicts = await Promise.all(
    uploads.map(async ({ path, url }) => {
      try {
        const head = await readFileHead(url);
        const fileName = parseStorageFileUrl(url)?.fileName ?? "";
        return head !== null && isImageOfItsExtension(head, fileName) ? null : path;
      } catch (error) {
        logger.error(loggableError(error), "Could not read a Pop-up upload's type");
        return path;
      }
    })
  );
  return verdicts.filter((path): path is string => path !== null);
};
