import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TUserLocale } from "@formbricks/types/user";
import { getUserEmail, getUserLocale } from "./user";

// Mock prisma
vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

describe("getUserEmail", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("should return user email if user is found", async () => {
    const mockUser = { id: "test-user-id", email: "test@example.com" };
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      mockUser as Awaited<ReturnType<typeof prisma.user.findUnique>>
    );

    const email = await getUserEmail("test-user-id");
    expect(email).toBe("test@example.com");
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "test-user-id" },
      select: { email: true },
    });
  });

  test("should return null if user is not found", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);

    const email = await getUserEmail("non-existent-user-id");
    expect(email).toBeNull();
  });

  test("should throw DatabaseError if PrismaClientKnownRequestError occurs", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
      code: "P2001",
      clientVersion: "2.0.0",
      meta: { target: "" }, // meta is required by the type
    });
    vi.mocked(prisma.user.findUnique).mockRejectedValue(prismaError);

    await expect(getUserEmail("test-user-id")).rejects.toThrow(DatabaseError);
  });

  test("should re-throw other errors", async () => {
    const genericError = new Error("Generic Error");
    vi.mocked(prisma.user.findUnique).mockRejectedValue(genericError);

    await expect(getUserEmail("test-user-id")).rejects.toThrow("Generic Error");
  });
});

describe("getUserLocale", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("should return user locale if user is found", async () => {
    const mockUser = { id: "test-user-id", locale: "en-US" as TUserLocale };
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      mockUser as Awaited<ReturnType<typeof prisma.user.findUnique>>
    );

    const locale = await getUserLocale("test-user-id");
    expect(locale).toBe("en-US");
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "test-user-id" },
      select: { locale: true },
    });
  });

  test("returns undefined for a stored locale the app does not support, so callers fall back", async () => {
    // Typed `string`, not a locale literal: the column only holds supported locales, and this row is a corrupt one.
    const unsupportedLocale: string = "xx-XX";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ locale: unsupportedLocale } as Awaited<
      ReturnType<typeof prisma.user.findUnique>
    >);

    await expect(getUserLocale("test-user-id")).resolves.toBeUndefined();
  });

  test("should return undefined if user is not found", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);

    const locale = await getUserLocale("non-existent-user-id");
    expect(locale).toBeUndefined();
  });

  test("should throw DatabaseError if PrismaClientKnownRequestError occurs", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
      code: "P2001",
      clientVersion: "2.0.0",
    });
    vi.mocked(prisma.user.findUnique).mockRejectedValue(prismaError);

    await expect(getUserLocale("test-user-id")).rejects.toThrow(DatabaseError);
  });

  test("should re-throw other errors", async () => {
    const genericError = new Error("Generic Error");
    vi.mocked(prisma.user.findUnique).mockRejectedValue(genericError);

    await expect(getUserLocale("test-user-id")).rejects.toThrow("Generic Error");
  });
});
