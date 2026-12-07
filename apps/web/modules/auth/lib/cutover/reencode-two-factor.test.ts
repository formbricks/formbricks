import { base32 } from "@better-auth/utils/base32";
import { symmetricDecrypt as baDecrypt } from "better-auth/crypto";
import { describe, expect, test, vi } from "vitest";
import { symmetricEncrypt } from "@/lib/crypto";
import {
  LegacyTwoFactorShapeError,
  reencodeTwoFactorBackupCodes,
  reencodeTwoFactorSecret,
} from "./reencode-two-factor";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: {} }));

const KEY = "0123456789abcdef0123456789abcdef";
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef" }));

const AUTH_SECRET = "test-auth-secret-that-is-long-enough-32";
const legacy = (plaintext: string) => symmetricEncrypt(plaintext, KEY);
/** A 32-character base32 secret of 20 bytes, each byte set by `byte`. */
const secretOf = (byte: (index: number) => number) =>
  base32.encode(
    Uint8Array.from({ length: 20 }, (_, i) => byte(i)),
    { padding: false }
  );

describe("reencodeTwoFactorSecret: the migration's shape rule", () => {
  test("re-encodes a 7-bit 20-byte secret byte for byte", async () => {
    const secret = secretOf((i) => i * 5);
    const encrypted = await reencodeTwoFactorSecret(legacy(secret), AUTH_SECRET);
    const stored = await baDecrypt({ key: AUTH_SECRET, data: encrypted });
    expect(Buffer.from(stored, "latin1")).toEqual(
      Buffer.from(Uint8Array.from({ length: 20 }, (_, i) => i * 5))
    );
  });

  test.each([
    ["a byte above 0x7F", secretOf((i) => (i === 3 ? 0x80 : 0x41))],
    ["lowercase base32", secretOf(() => 0x41).toLowerCase()],
    ["16 bytes", base32.encode(new Uint8Array(16), { padding: false })],
    ["not base32", "!".repeat(32)],
  ])("refuses %s", async (_, secret) => {
    await expect(reencodeTwoFactorSecret(legacy(secret), AUTH_SECRET)).rejects.toBeInstanceOf(
      LegacyTwoFactorShapeError
    );
  });
});

describe("reencodeTwoFactorBackupCodes: the migration's shape rule", () => {
  test("keeps unused codes, hyphenated, and drops consumed (null) slots", async () => {
    const encrypted = await reencodeTwoFactorBackupCodes(
      legacy(JSON.stringify(["a1b2c3d4e5", null, "0f0f0f0f0f"])),
      AUTH_SECRET
    );
    expect(JSON.parse(await baDecrypt({ key: AUTH_SECRET, data: encrypted }))).toEqual([
      "a1b2c-3d4e5",
      "0f0f0-f0f0f",
    ]);
  });

  test.each([
    ["not JSON", "not-json"],
    ["not an array", JSON.stringify({ codes: [] })],
    ["a code of the wrong length", JSON.stringify(["a1b2c3d4e5f6"])],
    ["an uppercase code", JSON.stringify(["A1B2C3D4E5"])],
    ["a number", JSON.stringify([12345])],
  ])("refuses %s", async (_, plaintext) => {
    await expect(reencodeTwoFactorBackupCodes(legacy(plaintext), AUTH_SECRET)).rejects.toBeInstanceOf(
      LegacyTwoFactorShapeError
    );
  });

  test("a value that doesn't decrypt fails as a decrypt error, not a shape error", async () => {
    const error = await reencodeTwoFactorBackupCodes("not-an-envelope", AUTH_SECRET).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(LegacyTwoFactorShapeError);
  });
});
