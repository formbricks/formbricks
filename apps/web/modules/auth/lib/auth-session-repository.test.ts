import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import {
  getSessionTokensByIds,
  getSessionTokensByUserId,
  getSessionsByUserId,
} from "./auth-session-repository";

vi.mock("@formbricks/database", () => ({
  prisma: {
    session: {
      findMany: vi.fn(),
    },
  },
}));

describe("auth-session-repository", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("lists a user's unexpired session tokens", async () => {
    vi.mocked(prisma.session.findMany).mockResolvedValue([
      { sessionToken: "token-a" },
      { sessionToken: "token-b" },
    ] as never);

    await expect(getSessionTokensByUserId("user_1")).resolves.toEqual(["token-a", "token-b"]);
    // Expired rows are excluded on purpose: the count feeds the SSO-recovery audit event, where it is
    // read as "how many sessions the squatter was holding".
    expect(prisma.session.findMany).toHaveBeenCalledWith({
      where: { userId: "user_1", expires: { gt: expect.any(Date) } },
      select: { sessionToken: true },
    });
  });

  test("lists a user's unexpired sessions with their ids", async () => {
    vi.mocked(prisma.session.findMany).mockResolvedValue([
      { id: "session_a", sessionToken: "token-a" },
    ] as never);

    await expect(getSessionsByUserId("user_1")).resolves.toEqual([{ id: "session_a", token: "token-a" }]);
    expect(prisma.session.findMany).toHaveBeenCalledWith({
      where: { userId: "user_1", expires: { gt: expect.any(Date) } },
      select: { id: true, sessionToken: true },
    });
  });

  // Scoped to the user in the query itself, so a recorded id can't reach another user's session.
  test("reads the tokens of the user's sessions among the given ids", async () => {
    vi.mocked(prisma.session.findMany).mockResolvedValue([{ sessionToken: "token-a" }] as never);

    await expect(getSessionTokensByIds("user_1", ["session_a", "session_gone"])).resolves.toEqual([
      "token-a",
    ]);
    expect(prisma.session.findMany).toHaveBeenCalledWith({
      where: {
        userId: "user_1",
        id: { in: ["session_a", "session_gone"] },
        expires: { gt: expect.any(Date) },
      },
      select: { sessionToken: true },
    });
  });

  test("reads nothing for no ids", async () => {
    await expect(getSessionTokensByIds("user_1", [])).resolves.toEqual([]);
    expect(prisma.session.findMany).not.toHaveBeenCalled();
  });

  test("wraps prisma known errors from the id read in DatabaseError", async () => {
    vi.mocked(prisma.session.findMany).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("boom", { code: "P2024", clientVersion: "7.x" })
    );

    await expect(getSessionsByUserId("user_1")).rejects.toThrow(DatabaseError);
    await expect(getSessionTokensByIds("user_1", ["session_a"])).rejects.toThrow(DatabaseError);
  });

  test("returns an empty list for a user with no sessions", async () => {
    vi.mocked(prisma.session.findMany).mockResolvedValue([] as never);

    await expect(getSessionTokensByUserId("user_1")).resolves.toEqual([]);
  });

  test("wraps prisma known errors in DatabaseError", async () => {
    vi.mocked(prisma.session.findMany).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("boom", { code: "P2024", clientVersion: "7.x" })
    );

    await expect(getSessionTokensByUserId("user_1")).rejects.toThrow(DatabaseError);
  });
});
