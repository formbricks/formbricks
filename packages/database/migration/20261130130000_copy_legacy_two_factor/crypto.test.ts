import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hexToBytes } from "@noble/ciphers/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  decodeBase32,
  decryptLegacyValue,
  encryptForBetterAuth,
  isUsableLegacyKey,
  resolveBetterAuthSecret,
} from "./crypto";

const KEY_HEX = "0123456789abcdef".repeat(4);
const KEY_LATIN1 = "abcdefghijklmnopqrstuvwxyz012345";

const keyBuffer = (key: string) => Buffer.from(key, key.length === 32 ? "latin1" : "hex");

// Independent encryptions in the two formats `apps/web/lib/crypto.ts` has written (the web parity test
// covers the real helper).
const encryptGcm = (text: string, key: string): string => {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", keyBuffer(key), iv);
  const data = cipher.update(text, "utf8", "hex") + cipher.final("hex");
  return `${iv.toString("hex")}:${data}:${cipher.getAuthTag().toString("hex")}`;
};
const encryptCbc = (text: string, key: string): string => {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", keyBuffer(key), iv);
  return `${iv.toString("hex")}:${cipher.update(text, "utf8", "hex") + cipher.final("hex")}`;
};

// Better Auth's `rawDecrypt`: SHA-256 of the secret, a 24-byte nonce prefixed to the ciphertext.
const decryptBetterAuth = (hex: string, secret: string): string => {
  const bytes = hexToBytes(hex);
  const cipher = xchacha20poly1305(sha256(new TextEncoder().encode(secret)), bytes.subarray(0, 24));
  return new TextDecoder().decode(cipher.decrypt(bytes.subarray(24)));
};

describe("decryptLegacyValue", () => {
  test.each([KEY_HEX, KEY_LATIN1])("reads GCM and CBC values under a %s key", (key) => {
    expect(decryptLegacyValue(encryptGcm("JBSWY3DPEHPK3PXP", key), key)).toBe("JBSWY3DPEHPK3PXP");
    expect(decryptLegacyValue(encryptCbc("JBSWY3DPEHPK3PXP", key), key)).toBe("JBSWY3DPEHPK3PXP");
  });

  test("throws under the wrong key", () => {
    expect(() => decryptLegacyValue(encryptGcm("a", KEY_HEX), KEY_LATIN1)).toThrow(
      "Unsupported state or unable to authenticate data"
    );
  });

  test("throws on a truncated GCM tag", () => {
    const [iv, data, tag] = encryptGcm("secret", KEY_HEX).split(":");
    expect(() => decryptLegacyValue(`${iv}:${data}:${tag.slice(0, 8)}`, KEY_HEX)).toThrow(
      "Invalid authentication tag length: 4"
    );
  });

  test("throws on a tampered GCM value", () => {
    const [iv, data, tag] = encryptGcm("secret", KEY_HEX).split(":");
    const flipped = (Number.parseInt(data.slice(0, 2), 16) ^ 1).toString(16).padStart(2, "0");
    expect(() => decryptLegacyValue(`${iv}:${flipped}${data.slice(2)}:${tag}`, KEY_HEX)).toThrow(
      "Unsupported state or unable to authenticate data"
    );
  });
});

describe("isUsableLegacyKey", () => {
  test("accepts a 32-character key and a 64-hex key, nothing else", () => {
    expect(isUsableLegacyKey(KEY_LATIN1)).toBe(true);
    expect(isUsableLegacyKey(KEY_HEX)).toBe(true);
    expect(isUsableLegacyKey("short")).toBe(false);
    expect(isUsableLegacyKey("z".repeat(64))).toBe(false);
    expect(isUsableLegacyKey(KEY_HEX.slice(0, 62))).toBe(false);
  });

  test("reads a 64-hex key with trailing junk as the app does: the same 32 bytes", () => {
    // Node stops at the first invalid hex pair, in apps/web/lib/crypto.ts too, so the app runs on this key.
    expect(isUsableLegacyKey(`${KEY_HEX}zz`)).toBe(true);
    const value = encryptGcm("secret", KEY_HEX);
    expect(decryptLegacyValue(value, `${KEY_HEX}zz`)).toBe("secret");
  });
});

describe("encryptForBetterAuth", () => {
  test("round-trips through Better Auth's decryption and is bare hex", () => {
    const encrypted = encryptForBetterAuth("ünïcode and latin1 \u007f", "a-better-auth-secret");
    expect(encrypted).toMatch(/^[0-9a-f]+$/);
    expect(decryptBetterAuth(encrypted, "a-better-auth-secret")).toBe("ünïcode and latin1 \u007f");
  });

  test("uses a fresh nonce per call", () => {
    expect(encryptForBetterAuth("a", "s")).not.toBe(encryptForBetterAuth("a", "s"));
  });
});

describe("resolveBetterAuthSecret", () => {
  test("prefers BETTER_AUTH_SECRET, falls back to NEXTAUTH_SECRET, skips blank values", () => {
    expect(resolveBetterAuthSecret({ BETTER_AUTH_SECRET: "b", NEXTAUTH_SECRET: "n" })).toBe("b");
    expect(resolveBetterAuthSecret({ NEXTAUTH_SECRET: "n" })).toBe("n");
    expect(resolveBetterAuthSecret({ BETTER_AUTH_SECRET: "  ", NEXTAUTH_SECRET: "n" })).toBe("n");
    expect(resolveBetterAuthSecret({})).toBeUndefined();
  });

  test("returns the value untrimmed, as apps/web does", () => {
    expect(resolveBetterAuthSecret({ BETTER_AUTH_SECRET: " b " })).toBe(" b ");
  });
});

describe("decodeBase32", () => {
  test("decodes RFC 4648 test vectors", () => {
    expect(Buffer.from(decodeBase32("MZXW6YTBOI")).toString()).toBe("foobar");
    expect(Buffer.from(decodeBase32("JBSWY3DPEHPK3PXP")).toString("hex")).toBe("48656c6c6f21deadbeef");
  });

  test("decodes a 32-character secret to 20 bytes", () => {
    const bytes = Uint8Array.from(randomBytes(20), (byte) => byte & 0x7f);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = "";
    for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
    const encoded = bits
      .match(/.{5}/g)!
      .map((chunk) => alphabet[Number.parseInt(chunk, 2)])
      .join("");
    expect(decodeBase32(encoded)).toEqual(bytes);
  });
});
