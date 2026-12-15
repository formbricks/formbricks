import { afterEach, describe, expect, test, vi } from "vitest";
import { PHOTO_LIMITS } from "./limits";
import { FileUploadQueue } from "./upload-queue";

const file = (name: string) => new File(["photo"], name, { type: "image/jpeg" });
afterEach(() => vi.useRealTimers());
describe("file upload retries", () => {
  test("times out a stalled upload, releases submission and ignores its late result after retry", async () => {
    vi.useFakeTimers();
    let finish!: (url: string) => void;
    let signal: AbortSignal | undefined;
    const upload = vi.fn((_file: File, _name: string, abort?: AbortSignal, retry?: { token?: string }) => {
      signal = abort;
      if (retry) retry.token = "server-issued-token";
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    });
    const prepare = vi.fn(async (source: File) => source);
    const success = vi.fn();
    const change = vi.fn();
    const queue = new FileUploadQueue({ prepare, upload, success, change });
    try {
      queue.add(file("stalled.jpg"));
      await vi.advanceTimersByTimeAsync(PHOTO_LIMITS.uploadTimeoutMs);
      expect(change).toHaveBeenLastCalledWith([expect.objectContaining({ state: "failed" })]);
      expect(signal?.aborted).toBe(true);
      expect(await queue.settle()).toBe(false);
      upload.mockResolvedValueOnce("retry-url");
      queue.retry(0);
      expect(await queue.settle()).toBe(true);
      expect(prepare).toHaveBeenCalledOnce();
      const firstState = upload.mock.calls[0][3];
      expect(firstState).toEqual({ token: "server-issued-token" });
      expect(upload.mock.calls[1][3]).toBe(firstState);
      finish("late-url");
      await vi.advanceTimersByTimeAsync(0);
      expect(success).toHaveBeenCalledExactlyOnceWith("retry-url", "stalled.jpg");
    } finally {
      queue.dispose();
    }
  });
  test.each(["remove", "dispose"] as const)(
    "%s aborts an active upload and releases submission",
    async (action) => {
      let signal: AbortSignal | undefined;
      const upload = vi.fn((_file: File, _name: string, abort?: AbortSignal) => {
        signal = abort;
        return new Promise<string>(() => undefined);
      });
      const success = vi.fn();
      const queue = new FileUploadQueue({
        prepare: async (source) => source,
        upload,
        success,
        change: vi.fn(),
      });
      queue.add(file("cancelled.jpg"));
      await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      if (action === "remove") queue.remove(0);
      else queue.dispose();
      expect(signal?.aborted).toBe(true);
      expect(await queue.settle()).toBe(action === "remove");
      expect(success).not.toHaveBeenCalled();
    }
  );

  test("allows another network upload to finish while an earlier one waits", async () => {
    let release!: (url: string) => void;
    const success = vi.fn();
    const queue = new FileUploadQueue({
      prepare: async (source) => source,
      upload: async (source) =>
        source.name === "slow.jpg"
          ? new Promise((resolve) => {
              release = resolve;
            })
          : "fast-url",
      success,
      change: vi.fn(),
    });
    queue.add(file("slow.jpg"));
    queue.add(file("fast.jpg"));
    await vi.waitFor(() => expect(success).toHaveBeenCalledExactlyOnceWith("fast-url", "fast.jpg"));
    release("slow-url");
    expect(await queue.settle()).toBe(true);
    queue.dispose();
  });
  test("keeps successful files and reuses prepared bytes on a network retry", async () => {
    const prepare = vi.fn(async (source: File) => source);
    const upload = vi
      .fn()
      .mockResolvedValueOnce("good-url")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("retry-url");
    const success = vi.fn();
    const queue = new FileUploadQueue({ prepare, upload, success, change: vi.fn() });
    queue.add(file("good.jpg"));
    queue.add(file("retry.jpg"));
    expect(await queue.settle()).toBe(false);
    expect(success).toHaveBeenCalledExactlyOnceWith("good-url", "good.jpg");
    queue.retry(1);
    expect(await queue.settle()).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(success).toHaveBeenLastCalledWith("retry-url", "retry.jpg");
    queue.dispose();
  });
  test("never uploads a photo whose preparation failed", async () => {
    const upload = vi.fn();
    const queue = new FileUploadQueue({
      prepare: vi.fn().mockRejectedValue(new Error("invalid photo")),
      upload,
      success: vi.fn(),
      change: vi.fn(),
    });
    queue.add(file("bad.jpg"));
    expect(await queue.settle()).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    queue.dispose();
  });
  test("reserves slots synchronously and ignores a result after disposal", async () => {
    let finish!: (file: File) => void;
    const success = vi.fn();
    const upload = vi.fn();
    const queue = new FileUploadQueue({
      prepare: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      upload,
      success,
      change: vi.fn(),
    });
    const source = file("a.jpg");
    queue.add(source);
    expect(queue.size).toBe(1);
    await Promise.resolve();
    queue.dispose();
    finish(source);
    expect(await queue.settle()).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });
});
