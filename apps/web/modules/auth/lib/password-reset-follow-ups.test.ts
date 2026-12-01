import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  createPasswordResetFollowUpHook,
  rememberPasswordResetUserBeforeHandler,
} from "./password-reset-follow-ups";

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));

type THookContext = Parameters<typeof rememberPasswordResetUserBeforeHandler>[0];

/** One request: the auth context object Better Auth shares between its hooks. */
const request = (
  body: Record<string, unknown> = { token: "tok" },
  verification: unknown = { value: "user_1", expiresAt: new Date(Date.now() + 60_000) }
) => {
  const authContext = {
    internalAdapter: { findVerificationValue: vi.fn(async () => verification) },
  };
  const before = { path: "/reset-password", body, query: undefined, context: authContext };
  const db = { path: "/reset-password", context: authContext };
  return { before: before as unknown as THookContext, db, authContext };
};

describe("password-reset follow-ups", () => {
  const runFollowUps = vi.fn(async (_userId: string) => {});
  const hook = createPasswordResetFollowUpHook(runFollowUps);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("run once, for the user the request's token belongs to, when the password update commits", async () => {
    const { before, db, authContext } = request();

    await rememberPasswordResetUserBeforeHandler(before);
    await hook(1, db);
    await hook(1, db); // a second account write in the same request

    expect(authContext.internalAdapter.findVerificationValue).toHaveBeenCalledWith("reset-password:tok");
    expect(runFollowUps).toHaveBeenCalledOnce();
    expect(runFollowUps).toHaveBeenCalledWith("user_1");
  });

  test("take the user from a created credential account when the token wasn't recorded", async () => {
    const { db } = request();

    await hook({ userId: "user_2", providerId: "credential" }, db);

    expect(runFollowUps).toHaveBeenCalledWith("user_2");
  });

  test("ignore every other route and writes outside a request", async () => {
    const { before, db } = request();
    await rememberPasswordResetUserBeforeHandler(before);

    await hook(1, { ...db, path: "/change-password" });
    await hook(1, null);

    expect(runFollowUps).not.toHaveBeenCalled();
  });

  test("log and skip when the committed reset can't be tied to a user", async () => {
    const { db } = request();

    await hook(1, db);
    await hook({ userId: "user_3", providerId: "google" }, db);

    expect(runFollowUps).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["an expired token", { token: "tok" }, { value: "user_1", expiresAt: new Date(Date.now() - 1) }],
    ["an unknown token", { token: "tok" }, null],
    ["no token", {}, { value: "user_1", expiresAt: new Date(Date.now() + 60_000) }],
  ])("record no user for %s", async (_, body, verification) => {
    const { before, db } = request(body, verification);

    await rememberPasswordResetUserBeforeHandler(before);
    await hook(1, db);

    expect(runFollowUps).not.toHaveBeenCalled();
  });

  test("read the token from the query too, and ignore other paths before", async () => {
    const { before, db, authContext } = request({});
    await rememberPasswordResetUserBeforeHandler({ ...before, query: { token: "from-query" } });
    await rememberPasswordResetUserBeforeHandler({ ...before, path: "/sign-in/email" });

    await hook(1, db);

    expect(authContext.internalAdapter.findVerificationValue).toHaveBeenCalledOnce();
    expect(authContext.internalAdapter.findVerificationValue).toHaveBeenCalledWith(
      "reset-password:from-query"
    );
    expect(runFollowUps).toHaveBeenCalledWith("user_1");
  });

  test("let a store failure through to Better Auth, which reads the same record next", async () => {
    const { before, authContext } = request();
    authContext.internalAdapter.findVerificationValue.mockRejectedValueOnce(new Error("socket closed"));

    await expect(rememberPasswordResetUserBeforeHandler(before)).resolves.toBeUndefined();
  });
});
