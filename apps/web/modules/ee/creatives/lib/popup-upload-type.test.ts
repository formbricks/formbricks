import { beforeEach, describe, expect, test, vi } from "vitest";
import { getFileStreamForDownload } from "@/modules/storage/service";
import { isOverFileSizeLimit } from "@/modules/ui/components/file-input/lib/file-size";
import type { TCreativeState } from "./creative";
import { POPUP_MAX_IMAGE_SIZE_MB } from "./popup-limits";
import { POPUP_MAX_IMAGE_BYTES, PopupUploadReadError, checkAddedPopupUploads } from "./popup-upload-type";

const { WORKSPACE_ID, UPLOAD_URL } = vi.hoisted(() => {
  const workspaceId = "clws1234567890123456789012";
  return { WORKSPACE_ID: workspaceId, UPLOAD_URL: `/storage/${workspaceId}/public/hero--fid--abc.png` };
});

vi.mock("@/modules/storage/service", () => ({ getFileStreamForDownload: vi.fn() }));
// The write rules and the workspace check have their own tests: here every added file is one to read.
vi.mock("./popup-write-rules", () => ({
  getAddedPopupUploads: () => [{ path: "content.sections[0].items[0].url", url: UPLOAD_URL }],
}));
vi.mock("./popup-uploads", () => ({ getInstanceOrigins: () => [], isWorkspaceUploadUrl: () => true }));

const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

/** A PNG of `size` bytes, sent in chunks of up to 1 MB, as storage reports it (`0` when it gives no length). */
const storeFile = (size: number, contentLength: number) => {
  vi.mocked(getFileStreamForDownload).mockResolvedValue({
    ok: true,
    data: {
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          for (let sent = 0; sent < size; sent += 1_000_000) {
            const chunk = new Uint8Array(Math.min(1_000_000, size - sent));
            if (sent === 0) chunk.set(PNG_HEAD.subarray(0, chunk.length));
            controller.enqueue(chunk);
          }
          controller.close();
        },
      }),
      contentType: "image/png",
      contentLength,
    },
  });
};

const tooLargeParams = async () =>
  (await checkAddedPopupUploads({} as TCreativeState, null, WORKSPACE_ID)).tooLargeParams;

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("checkAddedPopupUploads: the 5 MB limit", () => {
  test("takes exactly what the editor's file input takes, so a change to either is caught", () => {
    expect(isOverFileSizeLimit(POPUP_MAX_IMAGE_BYTES, POPUP_MAX_IMAGE_SIZE_MB)).toBe(false);
    expect(isOverFileSizeLimit(POPUP_MAX_IMAGE_BYTES + 1, POPUP_MAX_IMAGE_SIZE_MB)).toBe(true);
  });

  test("takes a file of exactly the limit and refuses one byte more, by the size storage gives", async () => {
    storeFile(PNG_HEAD.length, POPUP_MAX_IMAGE_BYTES);
    expect(await tooLargeParams()).toEqual([]);

    storeFile(PNG_HEAD.length, POPUP_MAX_IMAGE_BYTES + 1);
    expect(await tooLargeParams()).toEqual(["content.sections[0].items[0].url"]);
  });

  test("counts the bytes when storage gives no size, so an unknown size lets no large file through", async () => {
    storeFile(POPUP_MAX_IMAGE_BYTES, 0);
    expect(await tooLargeParams()).toEqual([]);

    storeFile(POPUP_MAX_IMAGE_BYTES + 1, 0);
    expect(await tooLargeParams()).toEqual(["content.sections[0].items[0].url"]);
  });

  test("a file of a known size within the limit is still checked for its type", async () => {
    storeFile(PNG_HEAD.length, PNG_HEAD.length);
    const checked = await checkAddedPopupUploads({} as TCreativeState, null, WORKSPACE_ID);
    expect(checked).toMatchObject({ tooLargeParams: [], wrongTypeParams: [], missingParams: [] });
  });
});

describe("checkAddedPopupUploads: storage failing", () => {
  const check = () => checkAddedPopupUploads({} as TCreativeState, null, WORKSPACE_ID);

  test("a body that fails after storage answered is a storage failure, not a plain error", async () => {
    vi.mocked(getFileStreamForDownload).mockResolvedValue({
      ok: true,
      data: {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("socket hang up"));
          },
        }),
        contentType: "image/png",
        contentLength: PNG_HEAD.length,
      },
    });

    const failure = await check().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PopupUploadReadError);
    expect(failure).toMatchObject({ code: "unknown" });
  });

  test("a body that arrives after the timeout is cancelled without a read", async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const pull = vi.fn();
    const cancel = vi.fn();
    let answer: (value: Awaited<ReturnType<typeof getFileStreamForDownload>>) => void = () => undefined;
    vi.mocked(getFileStreamForDownload).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );

    const checked = check();
    // Wait for the read to reach storage before the timeout fires.
    await vi.waitFor(() => expect(getFileStreamForDownload).toHaveBeenCalled());
    timeout.abort();
    await expect(checked).rejects.toMatchObject({ code: "timeout" });
    answer({
      ok: true,
      data: {
        body: new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 }),
        contentType: "image/png",
        contentLength: PNG_HEAD.length,
      },
    });

    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(pull).not.toHaveBeenCalled();
  });
});
