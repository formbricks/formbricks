import { createCipheriv, randomBytes } from "node:crypto";
import { prisma } from "@formbricks/database";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { hashSecret, symmetricEncrypt } from "@/lib/crypto";

/**
 * Seeds for the ENG-1825 legacy 2FA copy tests: users as a 6.2 database can hold them, with
 * `User.twoFactorSecret` / `User.backupCodes` encrypted the way the legacy settings flow wrote them.
 */
// A throwaway user in the integration database, not a credential.
export const PASSWORD = "Legacy-2fa-User1!"; // NOSONAR

/**
 * AES-256-CBC, the format `symmetricEncrypt` wrote before 2025-04-24 (`<iv>:<ciphertext>`). Test-only: it
 * seeds the legacy rows the migration must still read; nothing in the product encrypts with CBC.
 */
export const encryptLegacyCbc = (text: string): string => {
  const key = Buffer.from(ENCRYPTION_KEY, ENCRYPTION_KEY.length === 32 ? "latin1" : "hex");
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv); // NOSONAR: fixture for legacy CBC data, see above
  return `${iv.toString("hex")}:${cipher.update(text, "utf8", "hex") + cipher.final("hex")}`;
};

interface TLegacyUserOptions {
  email: string;
  twoFactorEnabled: boolean;
  secret: string | null;
  /** The stored array (bare 10-hex codes, `null` for a consumed slot), or `null` for a null column. */
  backupCodes: (string | null)[] | null;
  cbc?: boolean;
}

/** A user with a password and a credential account, so they can sign in and meet the 2FA challenge. */
export const createLegacyUser = async ({
  email,
  twoFactorEnabled,
  secret,
  backupCodes,
  cbc = false,
}: TLegacyUserOptions) => {
  const encrypt = (text: string) => (cbc ? encryptLegacyCbc(text) : symmetricEncrypt(text, ENCRYPTION_KEY));
  // Cost 4, like `seedOwner`: these tests are about the second factor, and bcrypt at the default
  // cost of 12 takes a few hundred milliseconds for this hash and again for every sign-in that checks it.
  const password = await hashSecret(PASSWORD, 4);
  const user = await prisma.user.create({
    data: {
      email,
      name: email.split("@")[0],
      emailVerified: true,
      password,
      twoFactorEnabled,
      twoFactorSecret: secret === null ? null : encrypt(secret),
      backupCodes: backupCodes === null ? null : encrypt(JSON.stringify(backupCodes)),
    },
  });
  await prisma.account.create({
    data: {
      userId: user.id,
      type: "credential",
      provider: "credential",
      providerAccountId: user.id,
      password,
    },
  });
  return user;
};

export const allCookies = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
