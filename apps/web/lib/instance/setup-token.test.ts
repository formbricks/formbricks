import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { symmetricDecrypt, symmetricEncrypt } from "@/lib/crypto";
import {
  deleteGeneratedSetupToken,
  ensureGeneratedSetupToken,
  getSetupToken,
  isSetupTokenRequired,
} from "./setup-token";

const { KEY, overrides } = vi.hoisted(() => ({
  KEY: "0123456789abcdef".repeat(4),
  overrides: { SETUP_TOKEN: undefined as string | undefined, SIGNUP_ENABLED: false },
}));
vi.mock("@/lib/constants", () => ({
  ENCRYPTION_KEY: KEY,
  get SETUP_TOKEN() {
    return overrides.SETUP_TOKEN;
  },
  get SIGNUP_ENABLED() {
    return overrides.SIGNUP_ENABLED;
  },
}));

const OPERATOR_TOKEN = "0123456789abcdef-setup-token";

/** One stored row, behaving as Postgres does for the three writes the store makes. */
let storedToken: string | null;
beforeEach(() => {
  overrides.SETUP_TOKEN = undefined;
  overrides.SIGNUP_ENABLED = false;
  storedToken = null;
  prisma.instanceSetupToken.findUnique.mockImplementation((() =>
    Promise.resolve(storedToken ? { encryptedToken: storedToken } : null)) as never);
  prisma.instanceSetupToken.createMany.mockImplementation((({
    data,
  }: {
    data: { encryptedToken: string }[];
  }) => {
    const count = storedToken ? 0 : 1;
    storedToken ??= data[0].encryptedToken;
    return Promise.resolve({ count });
  }) as never);
  prisma.instanceSetupToken.updateMany.mockImplementation((({
    where,
    data,
  }: {
    where: { encryptedToken: string };
    data: { encryptedToken: string };
  }) => {
    if (storedToken !== where.encryptedToken) return Promise.resolve({ count: 0 });
    storedToken = data.encryptedToken;
    return Promise.resolve({ count: 1 });
  }) as never);
});

describe("isSetupTokenRequired", () => {
  test.each([
    { signupEnabled: false, token: undefined, required: true },
    { signupEnabled: false, token: OPERATOR_TOKEN, required: true },
    { signupEnabled: true, token: undefined, required: false },
    { signupEnabled: true, token: OPERATOR_TOKEN, required: true },
  ])(
    "sign-up enabled $signupEnabled, SETUP_TOKEN $token: $required",
    ({ signupEnabled, token, required }) => {
      overrides.SIGNUP_ENABLED = signupEnabled;
      overrides.SETUP_TOKEN = token;
      expect(isSetupTokenRequired()).toBe(required);
    }
  );
});

describe("ensureGeneratedSetupToken", () => {
  test("generates 256 random bits and stores them only encrypted", async () => {
    const token = await ensureGeneratedSetupToken();

    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(storedToken).not.toContain(token);
    expect(symmetricDecrypt(storedToken ?? "", KEY)).toBe(token);
  });

  test("returns the same token on the next boot, without writing", async () => {
    const token = await ensureGeneratedSetupToken();
    prisma.instanceSetupToken.createMany.mockClear();

    await expect(ensureGeneratedSetupToken()).resolves.toBe(token);
    expect(prisma.instanceSetupToken.createMany).not.toHaveBeenCalled();
    expect(prisma.instanceSetupToken.updateMany).not.toHaveBeenCalled();
  });

  test("replicas that boot together return one token", async () => {
    const tokens = await Promise.all(Array.from({ length: 5 }, () => ensureGeneratedSetupToken()));
    expect(new Set(tokens).size).toBe(1);
  });

  test("replaces a token encrypted with another ENCRYPTION_KEY, once across replicas", async () => {
    storedToken = symmetricEncrypt("old-token", "fedcba9876543210".repeat(4));

    const tokens = await Promise.all([ensureGeneratedSetupToken(), ensureGeneratedSetupToken()]);

    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).toMatch(/^[0-9a-f]{64}$/);
    await expect(getSetupToken()).resolves.toBe(tokens[0]);
  });

  test("fails when the token is gone before it can be read back", async () => {
    prisma.instanceSetupToken.createMany.mockResolvedValue({ count: 0 });
    await expect(ensureGeneratedSetupToken()).rejects.toThrow("could not be read back");
  });
});

describe("getSetupToken", () => {
  test("SETUP_TOKEN wins over a generated token, without a query", async () => {
    await ensureGeneratedSetupToken();
    prisma.instanceSetupToken.findUnique.mockClear();
    overrides.SETUP_TOKEN = OPERATOR_TOKEN;

    await expect(getSetupToken()).resolves.toBe(OPERATOR_TOKEN);
    expect(prisma.instanceSetupToken.findUnique).not.toHaveBeenCalled();
  });

  test("is null, and creates nothing, before a token was generated", async () => {
    await expect(getSetupToken()).resolves.toBeNull();
    expect(prisma.instanceSetupToken.createMany).not.toHaveBeenCalled();
  });

  test("is null for a token it cannot decrypt", async () => {
    storedToken = symmetricEncrypt("old-token", "fedcba9876543210".repeat(4));
    await expect(getSetupToken()).resolves.toBeNull();
  });

  test("throws, rather than answering, when the database cannot be read", async () => {
    prisma.instanceSetupToken.findUnique.mockRejectedValue(new Error("connection lost"));
    await expect(getSetupToken()).rejects.toThrow("connection lost");
  });
});

test("deleteGeneratedSetupToken removes the singleton", async () => {
  await deleteGeneratedSetupToken();
  expect(prisma.instanceSetupToken.deleteMany).toHaveBeenCalledWith({ where: { id: "instance" } });
});
