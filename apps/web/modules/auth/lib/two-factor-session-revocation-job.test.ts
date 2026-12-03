import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { revokeUserSessionsCreatedBy } from "@/modules/auth/lib/session-revocation";
import { processTwoFactorSessionRevocationJob } from "./two-factor-session-revocation-job";

vi.mock("@/modules/auth/lib/session-revocation", () => ({ revokeUserSessionsCreatedBy: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

const data = {
  userId: "user_1",
  cutoff: "2026-12-03T10:00:00.000Z",
  keepSessionTokenHash: "a".repeat(64),
};
const context = (attempt: number) => ({
  attempt,
  maxAttempts: 8,
  jobId: "job",
  jobName: "two-factor-session-revocation.process",
  queueName: "background-jobs",
});

describe("processTwoFactorSessionRevocationJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("revokes the sessions from before the change's cutoff, keeping the hashed one", async () => {
    vi.mocked(revokeUserSessionsCreatedBy).mockResolvedValue(2);

    await processTwoFactorSessionRevocationJob(data, context(1));

    expect(revokeUserSessionsCreatedBy).toHaveBeenCalledWith({
      userId: "user_1",
      cutoff: new Date("2026-12-03T10:00:00.000Z"),
      keepSessionTokenHash: "a".repeat(64),
    });
  });

  test("throws on failure so BullMQ retries, logging by user id", async () => {
    vi.mocked(revokeUserSessionsCreatedBy).mockRejectedValue(new Error("redis down"));

    await expect(processTwoFactorSessionRevocationJob(data, context(3))).rejects.toThrow("redis down");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", attempt: 3, maxAttempts: 8 }),
      "Two-factor change: sign-out retry failed, will retry"
    );
  });

  test("says when the last attempt has failed", async () => {
    vi.mocked(revokeUserSessionsCreatedBy).mockRejectedValue(new Error("redis down"));

    await expect(processTwoFactorSessionRevocationJob(data, context(8))).rejects.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(Object),
      "Two-factor change: other sessions were not signed out, retries exhausted"
    );
  });
});
