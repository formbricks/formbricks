import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { invalidateWorkspaceStates } from "./invalidate-workspace-states";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@/lib/cache", () => ({ cache: { del: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });
});

describe("invalidateWorkspaceStates", () => {
  test("clears both cached SDK payloads of every deleted workspace in one call", async () => {
    await invalidateWorkspaceStates(["ws1", "ws2"]);

    expect(cache.del).toHaveBeenCalledWith([
      createCacheKey.workspace.state("ws1"),
      createCacheKey.workspace.targeting("ws1"),
      createCacheKey.workspace.state("ws2"),
      createCacheKey.workspace.targeting("ws2"),
    ]);
  });

  test("calls Redis for nothing when no workspace was deleted", async () => {
    await invalidateWorkspaceStates([]);

    expect(cache.del).not.toHaveBeenCalled();
  });

  test("logs and never throws when Redis fails, so the deletion still succeeds", async () => {
    vi.mocked(cache.del).mockResolvedValueOnce({
      ok: false,
      error: { code: "redis_operation_error" },
    } as never);
    await expect(invalidateWorkspaceStates(["ws1"])).resolves.toBeUndefined();

    vi.mocked(cache.del).mockRejectedValueOnce(new Error("down"));
    await expect(invalidateWorkspaceStates(["ws1"])).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
