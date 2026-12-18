// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { FILE_LIMIT, FILE_PICK_EVENT } from "./constants";
import { prepareFilesForUpload } from "./file-upload-selection";
import {
  type TNativeFilePickSubscription,
  filesFromNativePick,
  nativePickerMimeTypes,
  subscribeToNativeFilePick,
} from "./native-file-pick";

describe("nativePickerMimeTypes", () => {
  test("lists each allowed type's MIME type once, comma-separated, as the Android SDK splits it", () => {
    expect(nativePickerMimeTypes(["jpg", "jpeg", "pdf"])).toBe("image/jpeg,application/pdf");
  });

  test("gives nothing when the question takes every type, so the chooser stays unfiltered", () => {
    expect(nativePickerMimeTypes(undefined)).toBeUndefined();
    expect(nativePickerMimeTypes([])).toBeUndefined();
  });
});

const JPEG = { name: "IMG_0042.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,aGVsbG8=" };

/** What the bundle's `onFilePick` (src/index.ts) dispatches when the Android SDK calls it. */
const dispatchNativePick = (detail: unknown): void => {
  globalThis.dispatchEvent(new CustomEvent(FILE_PICK_EVENT, { detail }));
};

const subscriptions: TNativeFilePickSubscription[] = [];
const subscribe = (onFiles: (files: File[]) => void): TNativeFilePickSubscription => {
  const subscription = subscribeToNativeFilePick(onFiles);
  subscriptions.push(subscription);
  return subscription;
};

afterEach(() => {
  subscriptions.splice(0).forEach((subscription) => {
    subscription.unsubscribe();
  });
  vi.restoreAllMocks();
});

describe("subscribeToNativeFilePick", () => {
  test("hands the picked files to the only File Upload element listening", () => {
    const onFiles = vi.fn();
    subscribe(onFiles);

    dispatchNativePick([JPEG]);

    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0].map((file: File) => file.name)).toEqual(["IMG_0042.jpg"]);
  });

  test("stops listening once the element unmounts", () => {
    const removeListener = vi.spyOn(globalThis, "removeEventListener");
    const onFiles = vi.fn();
    subscribe(onFiles).unsubscribe();

    dispatchNativePick([JPEG]);

    expect(onFiles).not.toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith(FILE_PICK_EVENT, expect.any(Function));
  });

  test("with two elements on screen, the one the respondent tapped last takes the files", () => {
    const first = vi.fn();
    const second = vi.fn();
    const firstSubscription = subscribe(first);
    const secondSubscription = subscribe(second);

    secondSubscription.claim();
    dispatchNativePick([JPEG]);
    firstSubscription.claim();
    dispatchNativePick([JPEG]);

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });

  test("with two elements and no tap yet, nobody takes the files", () => {
    const first = vi.fn();
    const second = vi.fn();
    subscribe(first);
    subscribe(second);

    dispatchNativePick([JPEG]);

    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  test("a tapped element that unmounts gives the files back to the one left", () => {
    const remaining = vi.fn();
    subscribe(remaining);
    const leaving = subscribe(vi.fn());
    leaving.claim();
    leaving.unsubscribe();

    dispatchNativePick([JPEG]);

    expect(remaining).toHaveBeenCalledTimes(1);
  });

  test("ignores an event with no usable file", () => {
    const onFiles = vi.fn();
    subscribe(onFiles);

    dispatchNativePick([{ name: "broken.jpg", type: "image/jpeg", base64: "***" }]);
    dispatchNativePick("not a list");

    expect(onFiles).not.toHaveBeenCalled();
  });
});

describe("files from the Android SDK go through the same checks as picked files", () => {
  const MB = 1024 * 1024;
  const base64OfSize = (bytes: number): string => btoa("x".repeat(bytes));

  /** Runs a native pick through `prepareFilesForUpload`, the way the File Upload element does. */
  const pickNatively = async (
    detail: unknown,
    element: Parameters<typeof prepareFilesForUpload>[1],
    optimize: (files: File[]) => Promise<File[]> = (files) => Promise.resolve(files)
  ) => {
    const picked = new Promise<File[]>((resolve) => {
      subscribe(resolve);
    });
    dispatchNativePick(detail);
    return prepareFilesForUpload(await picked, element, optimize);
  };

  test("rejects a file type the question doesn't take", async () => {
    const result = await pickNatively([{ name: "notes.pdf", type: "application/pdf", base64: "aGVsbG8=" }], {
      allowedFileExtensions: ["jpg"],
    });

    expect(result.noValidType).toBe(true);
    expect(result.filesToUpload).toEqual([]);
  });

  test("rejects a file over the max file size", async () => {
    const result = await pickNatively(
      [{ name: "big.jpg", type: "image/jpeg", base64: base64OfSize(2 * MB) }],
      { maxSizeInMB: 1 }
    );

    expect(result.sizeRejectedFiles).toEqual(["big.jpg"]);
  });

  test("optimizes the photo when the question has it on", async () => {
    const optimized = new File(["small"], "IMG_0042.jpg", { type: "image/jpeg" });
    const optimize = vi.fn(() => Promise.resolve([optimized]));

    const result = await pickNatively([JPEG], { optimizePhotos: true }, optimize);

    expect(optimize).toHaveBeenCalledTimes(1);
    expect(result.filesToUpload).toEqual([optimized]);
  });
});

describe("filesFromNativePick", () => {
  test("turns the Android SDK's data-URL entries into files with their name, type and bytes", async () => {
    const [file] = filesFromNativePick([
      { name: "IMG_0042.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,aGVsbG8=" },
    ]);

    expect(file.name).toBe("IMG_0042.jpg");
    expect(file.type).toBe("image/jpeg");
    expect(await file.text()).toBe("hello");
  });

  test("reads base64 that comes without a data: prefix", async () => {
    const [file] = filesFromNativePick([{ name: "notes.txt", type: "text/plain", base64: "aGVsbG8=" }]);

    expect(await file.text()).toBe("hello");
  });

  test("skips malformed entries and keeps the good ones", () => {
    const files = filesFromNativePick([
      null,
      "IMG_0042.jpg",
      { name: "no-bytes.jpg", type: "image/jpeg" },
      { name: "", type: "image/jpeg", base64: "aGVsbG8=" },
      { name: "broken.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,***" },
      // The SDK writes this when it can't read the picked file: "null" would decode to 3 junk bytes.
      { name: "unreadable.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,null" },
      { name: "empty.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64," },
      { name: "good.jpg", type: "image/jpeg", base64: "aGVsbG8=" },
    ]);

    expect(files.map((file) => file.name)).toEqual(["good.jpg"]);
  });

  test("keeps a file whose type the SDK couldn't tell, with an empty type", () => {
    const [file] = filesFromNativePick([{ name: "scan.pdf", type: null, base64: "aGVsbG8=" }]);

    expect(file.name).toBe("scan.pdf");
    expect(file.type).toBe("");
  });

  test("reads no more entries than a File Upload question takes, so a huge event isn't decoded", () => {
    const entries = Array.from({ length: FILE_LIMIT + 5 }, (_, index) => ({
      name: `IMG_${index}.jpg`,
      type: "image/jpeg",
      base64: "aGVsbG8=",
    }));
    const atob = vi.spyOn(globalThis, "atob");

    const files = filesFromNativePick(entries);

    expect(FILE_LIMIT).toBe(25);
    expect(files.map((file) => file.name)).toEqual(entries.slice(0, 25).map((entry) => entry.name));
    expect(atob).toHaveBeenCalledTimes(25);
  });

  test("returns no files when the event carries no list", () => {
    expect(filesFromNativePick(undefined)).toEqual([]);
    expect(filesFromNativePick({ name: "a.jpg", type: "image/jpeg", base64: "aGVsbG8=" })).toEqual([]);
  });
});
