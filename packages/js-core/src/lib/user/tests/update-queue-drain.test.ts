import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { setAttributes } from "@/lib/user/attribute";
import { sendUpdates } from "@/lib/user/update";
import { UpdateQueue } from "@/lib/user/update-queue";
import { setUserId } from "@/lib/user/user";
import { okVoid } from "@/types/error";

// The real command and update queues together: when an identify request goes out depends on both.
vi.mock("@/lib/common/status", () => ({
  checkSetup: vi.fn(() => ({ ok: true, data: undefined })),
}));

vi.mock("@/lib/common/config", () => ({
  Config: {
    getInstance: vi.fn(() => ({
      get: vi.fn(() => ({ user: { data: { userId: "user_0" } } })),
      update: vi.fn(),
    })),
  },
}));

vi.mock("@/lib/common/logger", () => ({
  Logger: {
    getInstance: vi.fn(() => ({ debug: vi.fn(), error: vi.fn() })),
  },
}));

vi.mock("@/lib/common/setup", () => ({
  tearDown: vi.fn(),
}));

vi.mock("@/lib/user/update", () => ({
  sendUpdates: vi.fn(),
}));

describe("identify requests and the command queue", () => {
  let queue: CommandQueue;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    (CommandQueue as unknown as { instance: null }).instance = null;
    (UpdateQueue as unknown as { instance: null }).instance = null;
    queue = CommandQueue.getInstance();
    vi.mocked(sendUpdates).mockResolvedValue({ ok: true, data: { hasWarnings: false } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("sends a single attribute update as soon as the command queue drains, without waiting on a timer", async () => {
    void queue.add(setAttributes, CommandType.UserAction, true, { plan: "free" });
    await queue.wait();
    // Settle promise callbacks only: no clock time passes, so no fixed delay can fire.
    await vi.advanceTimersByTimeAsync(0);

    expect(sendUpdates).toHaveBeenCalledTimes(1);
    expect(UpdateQueue.getInstance().hasPendingWork()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("sends a setUserId and setAttribute burst as one request", async () => {
    void queue.add(setUserId, CommandType.UserAction, true, "user_1");
    void queue.add(setAttributes, CommandType.UserAction, true, { plan: "free" });
    void queue.add(setAttributes, CommandType.UserAction, true, { company: "Acme" });
    await queue.wait();
    await vi.advanceTimersByTimeAsync(0);

    expect(sendUpdates).toHaveBeenCalledTimes(1);
    expect(sendUpdates).toHaveBeenCalledWith({
      updates: { userId: "user_1", attributes: { plan: "free", company: "Acme" } },
    });
  });

  test("a general action queued behind an attribute update runs once the update is sent", async () => {
    const order: string[] = [];
    vi.mocked(sendUpdates).mockImplementation(() => {
      order.push("send");
      return Promise.resolve({ ok: true, data: { hasWarnings: false } });
    });
    const track = (): ReturnType<typeof okVoid> => {
      order.push("track");
      return okVoid();
    };

    void queue.add(setUserId, CommandType.UserAction, true, "user_1");
    void queue.add(track, CommandType.GeneralAction, true);
    await queue.wait();
    await vi.advanceTimersByTimeAsync(0);

    expect(order).toEqual(["send", "track"]);
    expect(sendUpdates).toHaveBeenCalledTimes(1);
  });

  test("a survey waiting on identification inside a running command gets it without the timeout", async () => {
    let identified: boolean | null = null;
    const showSurvey = async (): Promise<ReturnType<typeof okVoid>> => {
      UpdateQueue.getInstance().updateUserId("user_1");
      void UpdateQueue.getInstance().processUpdates();
      identified = await UpdateQueue.getInstance().waitForPendingWork();
      return okVoid();
    };

    void queue.add(showSurvey, CommandType.UserAction, true);
    // Well short of the 5 s pending-work timeout.
    await vi.advanceTimersByTimeAsync(10);

    expect(identified).toBe(true);
    expect(sendUpdates).toHaveBeenCalledTimes(1);
  });

  test("an update queued while a general action's flush is in flight is sent before the action runs", async () => {
    const order: string[] = [];
    let resolveFirst: () => void = () => {};
    vi.mocked(sendUpdates)
      .mockImplementationOnce(() => {
        order.push("send 1");
        return new Promise((resolve) => {
          resolveFirst = () => {
            resolve({ ok: true, data: { hasWarnings: false } });
          };
        });
      })
      .mockImplementation(() => {
        order.push("send 2");
        return Promise.resolve({ ok: true, data: { hasWarnings: false } });
      });
    const track = (): ReturnType<typeof okVoid> => {
      order.push("track");
      return okVoid();
    };

    void queue.add(setAttributes, CommandType.UserAction, true, { plan: "free" });
    void queue.add(track, CommandType.GeneralAction, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["send 1"]);

    UpdateQueue.getInstance().updateAttributes({ company: "Acme" });
    resolveFirst();
    await vi.advanceTimersByTimeAsync(10);

    expect(order).toEqual(["send 1", "send 2", "track"]);
    expect(sendUpdates).toHaveBeenLastCalledWith({
      updates: { userId: "user_0", attributes: { company: "Acme" } },
    });
  });

  test("a failed flush before a general action neither skips the action nor stops the queue", async () => {
    vi.mocked(sendUpdates).mockRejectedValueOnce(new Error("network down"));
    const track = vi.fn(() => okVoid());

    void queue.add(setAttributes, CommandType.UserAction, true, { plan: "free" });
    void queue.add(track, CommandType.GeneralAction, true);
    await vi.advanceTimersByTimeAsync(10);
    expect(track).toHaveBeenCalledTimes(1);

    void queue.add(setAttributes, CommandType.UserAction, true, { plan: "pro" });
    await vi.advanceTimersByTimeAsync(10);

    expect(sendUpdates).toHaveBeenCalledTimes(2);
    expect(sendUpdates).toHaveBeenLastCalledWith({
      updates: { userId: "user_0", attributes: { plan: "pro" } },
    });
  });
});
