import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bytesToHex, managedNonce, utf8ToBytes } from "@noble/ciphers/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { createDecipheriv } from "node:crypto";

/**
 * The two ciphers this migration needs, copied rather than imported (ADR 0066).
 *
 * - The legacy `User.twoFactorSecret` / `User.backupCodes` envelope from `apps/web/lib/crypto.ts`
 *   (`symmetricDecrypt`): AES-256-GCM as `<iv>:<ciphertext>:<tag>`, or AES-256-CBC as `<iv>:<ciphertext>`
 *   for values written before 2025-04-24. The key is `ENCRYPTION_KEY`, read as latin1 when it is 32
 *   characters long and as hex otherwise.
 * - Better Auth's `symmetricEncrypt` (`better-auth/crypto`) with a plain string key: XChaCha20-Poly1305
 *   under SHA-256 of the secret, a managed nonce, bare hex output (no `$ba$` envelope).
 *
 * The runner imports every data migration on every boot, so importing `better-auth/crypto` here would have
 * to resolve in the runtime image forever. `@noble/*` are bundled into the built migration instead, at the
 * versions Better Auth resolves. The parity tests in `apps/web/integration` prove Better Auth reads this
 * output and that this decrypts what `apps/web/lib/crypto.ts` writes.
 */

const getLegacyKey = (encryptionKey: string): Buffer =>
  Buffer.from(encryptionKey, encryptionKey.length === 32 ? "latin1" : "hex");

/**
 * True when `ENCRYPTION_KEY` reads as the 32-byte AES-256 key `apps/web/lib/crypto.ts` expects, read the same
 * way. It checks the decoded length, not the hex syntax: Node stops decoding hex at the first invalid pair, so
 * 64 hex characters with trailing junk read as the same 32 bytes in the app and here. Refusing such a key
 * would block an upgrade on a key the running app accepts.
 */
export const isUsableLegacyKey = (encryptionKey: string): boolean =>
  getLegacyKey(encryptionKey).length === 32;

/** `symmetricDecrypt` from `apps/web/lib/crypto.ts`. Throws on a wrong key or a tampered value. */
export const decryptLegacyValue = (payload: string, encryptionKey: string): string => {
  const key = getLegacyKey(encryptionKey);
  const parts = payload.split(":");

  // Exactly one ":" is the legacy AES-256-CBC format.
  if (parts.length === 2) {
    const decipher = createDecipheriv("aes-256-cbc", key, Buffer.from(parts[0], "hex"));
    return decipher.update(parts[1], "hex", "utf8") + decipher.final("utf8");
  }

  const [ivHex, encryptedHex, tagHex] = parts;
  // `symmetricEncrypt` always wrote a 16-byte tag; pinning it refuses a truncated one.
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return decipher.update(encryptedHex, "hex", "utf8") + decipher.final("utf8");
};

/** Better Auth's `symmetricEncrypt({ key: secret, data })` for a plain string key. */
export const encryptForBetterAuth = (data: string, secret: string): string => {
  const key = sha256(utf8ToBytes(secret));
  return bytesToHex(managedNonce(xchacha20poly1305)(key).encrypt(utf8ToBytes(data)));
};

/**
 * The secret `apps/web` hands Better Auth: `AUTH_SECRET` in `apps/web/lib/constants.ts`, the first of
 * `BETTER_AUTH_SECRET` and `NEXTAUTH_SECRET` that is set to more than whitespace, used as it is.
 *
 * With `BETTER_AUTH_SECRETS` set, Better Auth still reads bare hex with this secret (its `legacySecret`).
 */
export const resolveBetterAuthSecret = (env: NodeJS.ProcessEnv): string | undefined =>
  [env.BETTER_AUTH_SECRET, env.NEXTAUTH_SECRET].find(
    (value): value is string => value !== undefined && value.trim().length > 0
  );

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32, no padding. The caller has already checked the alphabet and the length. */
export const decodeBase32 = (value: string): Uint8Array => {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of value) {
    buffer = ((buffer << 5) | BASE32_ALPHABET.indexOf(char)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
};
