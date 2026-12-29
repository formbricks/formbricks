import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { isDomException } from "@/lib/utils";
import { PHOTO_WORKER_SOURCE, createBlobPhotoWorker } from "./blob-worker";

type TWorkerCallbacks = Parameters<typeof createBlobPhotoWorker>[0];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Runs the worker script in a bare context with fake browser image tools; returns what it posted. */
const runWorkerScript = async (createImageBitmap: (...args: unknown[]) => Promise<unknown>) => {
  const posted: unknown[] = [];
  const canvases: { width: number; height: number; drawn: unknown[]; encodedWith?: unknown }[] = [];
  const encoded = new Blob(["jpeg"], { type: "image/jpeg" });
  class OffscreenCanvas {
    drawn: unknown[] = [];
    encodedWith?: unknown;
    constructor(
      public width: number,
      public height: number
    ) {
      canvases.push(this);
    }
    getContext() {
      return { drawImage: (...args: unknown[]) => this.drawn.push(args) };
    }
    convertToBlob(options: unknown) {
      this.encodedWith = options;
      return Promise.resolve(encoded);
    }
  }
  const self: { onmessage?: (event: unknown) => Promise<void>; postMessage: (data: unknown) => void } = {
    postMessage: (data) => posted.push(data),
  };
  runInNewContext(PHOTO_WORKER_SOURCE, { self, createImageBitmap, OffscreenCanvas, String });
  const file = new Blob(["photo"]);
  await self.onmessage?.({ data: { file, width: 2560, height: 1707, quality: 0.9 } });
  return { posted, canvases, encoded, file };
};

describe("the worker script", () => {
  test("decodes at the target size, draws it and posts back a JPEG at the given quality", async () => {
    const bitmap = { close: vi.fn<ImageBitmap["close"]>() };
    const createImageBitmap = vi.fn<(...args: unknown[]) => Promise<unknown>>(() => Promise.resolve(bitmap));

    const { posted, canvases, encoded, file } = await runWorkerScript(createImageBitmap);

    expect(createImageBitmap).toHaveBeenCalledWith(file, {
      imageOrientation: "from-image",
      resizeWidth: 2560,
      resizeHeight: 1707,
      resizeQuality: "high",
    });
    expect(canvases).toEqual([
      expect.objectContaining({
        width: 2560,
        height: 1707,
        drawn: [[bitmap, 0, 0, 2560, 1707]],
        encodedWith: { type: "image/jpeg", quality: 0.9 },
      }),
    ]);
    expect(bitmap.close).toHaveBeenCalled();
    expect(posted).toEqual([{ blob: encoded }]);
  });

  test("posts a fixed reason, not the browser's message, when it can't decode the photo", async () => {
    const { posted } = await runWorkerScript(() => Promise.reject(new Error("unsupported HEIC")));
    expect(posted).toEqual([{ error: "decode or encode failed" }]);
  });
});

describe("createBlobPhotoWorker", () => {
  const stubObjectUrls = () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:worker");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    return { createObjectURL, revokeObjectURL };
  };

  test("starts a worker from the script in memory and passes its messages and errors on", () => {
    const urls = stubObjectUrls();
    const instances: FakeWorker[] = [];
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: ((event: { preventDefault: () => void }) => void) | null = null;
      postMessage = vi.fn<Worker["postMessage"]>();
      terminate = vi.fn<Worker["terminate"]>();
      constructor(public url: string) {
        instances.push(this);
      }
    }
    vi.stubGlobal("Worker", FakeWorker);
    const onResult = vi.fn<TWorkerCallbacks["onResult"]>();
    const onFailure = vi.fn<TWorkerCallbacks["onFailure"]>();

    const worker = createBlobPhotoWorker({ onResult, onFailure });

    const [blob] = urls.createObjectURL.mock.calls[0] as unknown as [Blob];
    expect(blob.type).toBe("text/javascript");
    expect(instances[0].url).toBe("blob:worker");

    const request = { file: new Blob(), width: 1, height: 1, quality: 0.9 };
    worker.post(request);
    expect(instances[0].postMessage).toHaveBeenCalledWith(request);

    instances[0].onmessage?.({ data: { blob: "done" } });
    expect(onResult).toHaveBeenCalledWith({ blob: "done" });

    const preventDefault = vi.fn<Event["preventDefault"]>();
    instances[0].onerror?.({ preventDefault });
    expect(onFailure).toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalled();

    worker.terminate();
    expect(instances[0].terminate).toHaveBeenCalled();
    expect(urls.revokeObjectURL).toHaveBeenCalledWith("blob:worker");
  });

  test("throws and frees the URL when the page blocks the worker", () => {
    const urls = stubObjectUrls();
    const BlockedWorker = vi.fn<() => void>(function blockedWorker() {
      throw new DOMException("blocked by worker-src", "SecurityError");
    });
    vi.stubGlobal("Worker", BlockedWorker);

    expect(() =>
      createBlobPhotoWorker({
        onResult: vi.fn<TWorkerCallbacks["onResult"]>(),
        onFailure: vi.fn<TWorkerCallbacks["onFailure"]>(),
      })
    ).toThrow("worker-src");
    expect(urls.revokeObjectURL).toHaveBeenCalledWith("blob:worker");
  });

  test("reports a worker that Trusted Types refuses as blocked, so the original uploads", () => {
    const urls = stubObjectUrls();
    const RefusedWorker = vi.fn<() => void>(function refusedWorker() {
      throw new TypeError("This document requires 'TrustedScriptURL' assignment.");
    });
    vi.stubGlobal("Worker", RefusedWorker);

    let thrown: unknown;
    try {
      createBlobPhotoWorker({
        onResult: vi.fn<TWorkerCallbacks["onResult"]>(),
        onFailure: vi.fn<TWorkerCallbacks["onFailure"]>(),
      });
    } catch (error) {
      thrown = error;
    }

    expect(isDomException(thrown)).toBe(true);
    expect((thrown as DOMException).name).toBe("SecurityError");
    expect(urls.revokeObjectURL).toHaveBeenCalledWith("blob:worker");
  });
});
