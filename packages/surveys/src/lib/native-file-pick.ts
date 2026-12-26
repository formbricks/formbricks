import { type TAllowedFileExtension } from "@formbricks/types/storage";
import { FILE_LIMIT, FILE_PICK_EVENT, NATIVE_PICK_MAX_FILE_MB } from "@/lib/constants";
import { getMimeType, isDomException } from "@/lib/utils";

const DATA_URL_PREFIX = /^data:[^,]*,/;

/**
 * The value of the file input's `data-accept-extensions`: the Android SDK splits it on commas and hands
 * it to Android's chooser as MIME types, so a question limited to some types only offers those. Unset
 * when the question takes every type, which leaves the chooser unfiltered.
 */
export const nativePickerMimeTypes = (
  allowedFileExtensions: readonly TAllowedFileExtension[] | undefined
): string | undefined => {
  if (!allowedFileExtensions?.length) return undefined;
  return [...new Set(allowedFileExtensions.map(getMimeType))].join(",");
};

const NATIVE_PICK_MAX_FILE_BYTES = NATIVE_PICK_MAX_FILE_MB * 1024 * 1024;

/** The bytes a base64 payload decodes to: 3 for every 4 characters, less its `=` padding (two at most). */
const decodedSize = (payload: string): number => {
  let padding = 0;
  if (payload.endsWith("==")) padding = 2;
  else if (payload.endsWith("=")) padding = 1;
  return Math.floor((payload.length * 3) / 4) - padding;
};

/**
 * One entry of the Android SDK's `formbricks:onFilePick` event, `{ name, type, base64 }`, as a File.
 * Shipped SDKs send `base64` as a data URL, and write `data:<type>;base64,null` when they can't read
 * the picked file. Anything that isn't a named file with real bytes gives `null`; a file past
 * NATIVE_PICK_MAX_FILE_MB gives its name, undecoded.
 */
const toFile = (entry: unknown): { file: File } | { oversizedName: string } | null => {
  if (typeof entry !== "object" || entry === null) return null;
  const { name, type, base64 } = entry as Record<string, unknown>;
  if (typeof name !== "string" || name === "" || typeof base64 !== "string") return null;

  const payload = base64.replace(DATA_URL_PREFIX, "");
  if (payload === "" || payload === "null") return null;
  if (decodedSize(payload) > NATIVE_PICK_MAX_FILE_BYTES) return { oversizedName: name };

  let binary: string;
  try {
    binary = atob(payload);
  } catch (error) {
    // Text that isn't base64 throws an InvalidCharacterError.
    if (isDomException(error)) return null;
    throw error;
  }
  const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);
  return { file: new File([bytes], name, { type: typeof type === "string" ? type : "" }) };
};

export interface TNativePick {
  files: File[];
  /** Names of the files past NATIVE_PICK_MAX_FILE_MB, left undecoded. */
  oversizedNames: string[];
}

/**
 * The files in a `formbricks:onFilePick` event's `detail`, skipping malformed entries. Entries past
 * FILE_LIMIT are not read: no answer holds more, so decoding them is wasted work.
 */
export const filesFromNativePick = (detail: unknown): TNativePick => {
  const pick: TNativePick = { files: [], oversizedNames: [] };
  if (!Array.isArray(detail)) return pick;
  for (const entry of detail.slice(0, FILE_LIMIT)) {
    const read = toFile(entry);
    if (read && "file" in read) pick.files.push(read.file);
    else if (read) pick.oversizedNames.push(read.oversizedName);
  }
  return pick;
};

export interface TNativeFilePickSubscription {
  /** Marks this element as the one the respondent tapped last. */
  claim: () => void;
  unsubscribe: () => void;
}

interface TSubscriber {
  onFiles: (files: File[], oversizedNames: string[]) => void;
}

// Module-wide, so two surveys on one page share them: the tap decides which element takes the files.
const subscribers: TSubscriber[] = [];
let claimedSubscriber: TSubscriber | null = null;

/*
 * Which File Upload element takes the files. The Android SDK opens its file chooser from a tap on a
 * file input and later dispatches one global event that names no element, while a page can hold several
 * mounted File Upload elements: two questions in one block, or the copies the stacked card renderer
 * keeps mounted. So the element whose file input was tapped last takes the files. With nothing tapped,
 * a lone element still takes them; with several and no tap, nobody does, rather than every element
 * uploading the same files.
 */
const pickSubscriber = (): TSubscriber | null => {
  if (claimedSubscriber) return claimedSubscriber;
  return subscribers.length === 1 ? subscribers[0] : null;
};

const handleNativeFilePick = (event: Event): void => {
  const subscriber = pickSubscriber();
  if (!subscriber || !(event instanceof CustomEvent)) return;
  const { files, oversizedNames } = filesFromNativePick(event.detail);
  if (files.length > 0 || oversizedNames.length > 0) subscriber.onFiles(files, oversizedNames);
};

/**
 * Listens for the Android SDK's `formbricks:onFilePick` event (dispatched by `onFilePick` in
 * src/index.ts) on behalf of one mounted File Upload element. One window listener serves every
 * element and goes away with the last one.
 */
export const subscribeToNativeFilePick = (
  onFiles: (files: File[], oversizedNames: string[]) => void
): TNativeFilePickSubscription => {
  const subscriber: TSubscriber = { onFiles };
  if (subscribers.length === 0) globalThis.addEventListener(FILE_PICK_EVENT, handleNativeFilePick);
  subscribers.push(subscriber);

  return {
    claim: () => {
      claimedSubscriber = subscriber;
    },
    unsubscribe: () => {
      const index = subscribers.indexOf(subscriber);
      if (index === -1) return;
      subscribers.splice(index, 1);
      if (claimedSubscriber === subscriber) claimedSubscriber = null;
      if (subscribers.length === 0) globalThis.removeEventListener(FILE_PICK_EVENT, handleNativeFilePick);
    },
  };
};
