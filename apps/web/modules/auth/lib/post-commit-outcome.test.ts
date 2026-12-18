import type { User } from "better-auth";
import { describe, expect, test } from "vitest";
import { recordDeletionCandidate, recordPostCommit, trackPostCommit } from "./post-commit-outcome";

describe("trackPostCommit", () => {
  test("reports a value, and no commit when nothing was recorded", async () => {
    expect(await trackPostCommit(() => Promise.resolve(7))).toEqual({
      ok: true,
      value: 7,
      committed: undefined,
    });
  });

  test("reports a commit recorded inside the call, even when the call then throws", async () => {
    const failure = new Error("cache cleanup failed");
    const outcome = await trackPostCommit(() => {
      recordPostCommit({ kind: "account-deletion", userId: "user_1" });
      return Promise.reject(failure);
    });

    expect(outcome).toEqual({
      ok: false,
      error: failure,
      committed: { kind: "account-deletion", userId: "user_1" },
    });
  });

  test("keeps concurrent calls apart, and ignores a record outside any call", async () => {
    recordPostCommit({ kind: "password-reset", userId: "nobody" });
    const [a, b] = await Promise.all([
      trackPostCommit(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        recordPostCommit({ kind: "password-reset", userId: "a" });
      }),
      trackPostCommit(async () => {}),
    ]);

    expect(a.committed).toEqual({ kind: "password-reset", userId: "a" });
    expect(b.committed).toBeUndefined();
  });

  test("reports the deletion candidate recorded inside the call, and ignores one outside any call", async () => {
    const user = { id: "user_1", email: "a@example.com" } as User;
    recordDeletionCandidate({ id: "nobody" } as User);
    const failure = new Error("active-sessions read failed");

    const outcome = await trackPostCommit(() => {
      recordDeletionCandidate(user);
      return Promise.reject(failure);
    });

    expect(outcome).toEqual({ ok: false, error: failure, deletionCandidate: user });
    expect((await trackPostCommit(() => Promise.resolve(1))).deletionCandidate).toBeUndefined();
  });
});
