import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  TWO_FACTOR_REMOVAL_PROOF_TTL_MS,
  keepRemovalProof,
  removalProofDigest,
  takeRemovalProof,
} from "./removal-proof";

const mocks = vi.hoisted(() => ({
  runRedisOperation: vi.fn(),
  set: vi.fn(),
  eval: vi.fn(),
  warn: vi.fn(),
}));

// The digest is checked for real: vitestSetup fakes `createHash`.
vi.mock("node:crypto", async () => await vi.importActual<typeof import("node:crypto")>("node:crypto"));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cache", () => ({ cache: { runRedisOperation: mocks.runRedisOperation } }));
vi.mock("@/lib/cache/lock", () => ({ COMPARE_AND_DELETE_SCRIPT: "compare-and-delete" }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: mocks.warn } }));

const KEY = "fb:two_factor:user_1:removal_proof";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runRedisOperation.mockImplementation((operation: (redis: unknown) => unknown) =>
    Promise.try(operation, { set: mocks.set, eval: mocks.eval })
  );
});

describe("removalProofDigest", () => {
  test("binds the proof to user, session and code, never holding either secret", () => {
    const digest = removalProofDigest("user_1", "session-token", "abcde-12345");

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain("session-token");
    expect(removalProofDigest("user_2", "session-token", "abcde-12345")).not.toBe(digest);
    expect(removalProofDigest("user_1", "other-session", "abcde-12345")).not.toBe(digest);
    expect(removalProofDigest("user_1", "session-token", "abcde-12346")).not.toBe(digest);
  });

  test("reads the code as the verify hook does: spacing, hyphens and the case of a hex code don't count", () => {
    const digest = removalProofDigest("user_1", "t", "abcde-12345");

    expect(removalProofDigest("user_1", "t", " abcde 12345 ")).toBe(digest);
    expect(removalProofDigest("user_1", "t", "ABCDE12345")).toBe(digest);
  });
});

describe("keepRemovalProof", () => {
  test("keeps the digest under the user's key for the proof's lifetime", async () => {
    await keepRemovalProof("user_1", "digest");

    expect(mocks.set).toHaveBeenCalledWith(KEY, "digest", {
      expiration: { type: "PX", value: TWO_FACTOR_REMOVAL_PROOF_TTL_MS },
    });
  });

  test("logs a failure instead of throwing, so the removal's own error stands", async () => {
    mocks.runRedisOperation.mockRejectedValue(new Error("Redis down"));

    await expect(keepRemovalProof("user_1", "digest")).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1" }),
      "Could not keep the two-factor removal proof"
    );
  });
});

describe("takeRemovalProof", () => {
  test.each([
    [1, true],
    [0, false],
  ])("deletes the proof only under this digest: Redis answering %s means %s", async (answer, taken) => {
    mocks.eval.mockResolvedValue(answer);

    expect(await takeRemovalProof("user_1", "digest")).toBe(taken);
    expect(mocks.eval).toHaveBeenCalledWith("compare-and-delete", { keys: [KEY], arguments: ["digest"] });
  });

  test("without Redis, there is no proof, and the code is checked as before", async () => {
    mocks.runRedisOperation.mockRejectedValue(new Error("Redis down"));

    expect(await takeRemovalProof("user_1", "digest")).toBe(false);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1" }),
      "Could not read the two-factor removal proof"
    );
  });
});
