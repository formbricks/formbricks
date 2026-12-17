import { afterEach, describe, expect, test, vi } from "vitest";
import { preparePhoto, setPhotoAssetBaseUrl } from "./client";
import { PHOTO_LIMITS } from "./limits";

class TestWorker {
  static instances: TestWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() {
    TestWorker.instances.push(this);
  }
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  TestWorker.instances = [];
  setPhotoAssetBaseUrl(undefined);
});
const photo = () => new File(["photo"], "camera.HEIC", { type: "image/heic" });
const setup = () => {
  vi.stubGlobal("Worker", TestWorker);
  setPhotoAssetBaseUrl("https://formbricks.example");
};

describe("photo worker lifecycle", () => {
  test("names the emitted format correctly and terminates the worker", async () => {
    setup();
    const result = preparePhoto(photo());
    await Promise.resolve();
    const worker = TestWorker.instances[0];
    worker.onmessage?.({ data: { blob: new Blob(["jpeg"], { type: "image/jpeg" }) } } as MessageEvent);
    const output = await result;
    expect(output.name).toBe("camera.jpg");
    expect(output.type).toBe("image/jpeg");
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  test("aborts processing without producing an original-upload fallback", async () => {
    setup();
    const abort = new AbortController();
    const result = preparePhoto(photo(), undefined, abort.signal);
    await Promise.resolve();
    abort.abort();
    await expect(result).rejects.toThrow("invalid");
    expect(TestWorker.instances[0].terminate).toHaveBeenCalledOnce();
  });
  test("terminates a stalled decoder at the wall-time limit", async () => {
    setup();
    vi.useFakeTimers();
    const result = preparePhoto(photo());
    await Promise.resolve();
    await Promise.all([
      expect(result).rejects.toThrow("timeout"),
      vi.advanceTimersByTimeAsync(PHOTO_LIMITS.timeoutMs),
    ]);
    expect(TestWorker.instances[0].terminate).toHaveBeenCalledOnce();
  });
  test("does not start a worker for non-photos or an oversized source", async () => {
    setup();
    const pdf = new File(["pdf"], "file.pdf", { type: "application/pdf" });
    expect(await preparePhoto(pdf)).toBe(pdf);
    const large = new File([new Uint8Array(PHOTO_LIMITS.sourceBytes + 1)], "large.jpg");
    await expect(preparePhoto(large)).rejects.toThrow("source_limit");
    expect(TestWorker.instances).toHaveLength(0);
  });
});
