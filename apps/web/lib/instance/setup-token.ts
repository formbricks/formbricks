import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@formbricks/database";
import { INSTANCE_SETUP_ID } from "@formbricks/types/instance";
import { ENCRYPTION_KEY, SETUP_TOKEN, SIGNUP_ENABLED } from "@/lib/constants";
import { symmetricDecrypt, symmetricEncrypt } from "@/lib/crypto";

/**
 * The setup token: what the first administrator of a fresh instance has to present (ENG-7313, ENG-7531).
 *
 * An operator can set it (`SETUP_TOKEN`). Otherwise the instance generates one at boot and prints it to its
 * console (`setup-token-announcement.ts`), so only someone who can read the container's output can claim the
 * instance. The gate that checks it is `modules/auth/lib/setup-authorization.ts`.
 */

/** 256 bits. Hex, so a double-click in a terminal selects the whole value. */
const GENERATED_TOKEN_BYTES = 32;

/** Whether the operator chose the token. It is then never generated, stored or printed. */
export const isSetupTokenOperatorSet = (): boolean => Boolean(SETUP_TOKEN);

/**
 * Whether creating the first administrator requires a setup token. Always, on a self-hosted instance: there
 * is no setting that turns it off. Cloud, development and E2E (`SIGNUP_ENABLED`) have no instance to claim,
 * and require one only when it is set.
 */
export const isSetupTokenRequired = (): boolean => isSetupTokenOperatorSet() || !SIGNUP_ENABLED;

const findStoredToken = async (): Promise<string | null> => {
  const row = await prisma.instanceSetupToken.findUnique({
    where: { id: INSTANCE_SETUP_ID },
    select: { encryptedToken: true },
  });
  return row?.encryptedToken ?? null;
};

/** Null when the token was encrypted with another `ENCRYPTION_KEY`: nobody can present it any more. */
const decryptToken = (encryptedToken: string): string | null => {
  try {
    return symmetricDecrypt(encryptedToken, ENCRYPTION_KEY);
  } catch {
    // `symmetricDecrypt` has logged it. Only the cipher can throw here, so no database error is swallowed.
    return null;
  }
};

/**
 * The token the first administrator has to present, or null when there is none to compare with yet, which
 * a caller must treat as a refusal. Never creates one: a token that was not printed is one nobody can know.
 */
export const getSetupToken = async (): Promise<string | null> => {
  if (SETUP_TOKEN) return SETUP_TOKEN;
  const stored = await findStoredToken();
  return stored ? decryptToken(stored) : null;
};

/**
 * The generated token, created if the instance has none it can read. Safe when replicas boot together:
 * the insert skips an existing row and the replacement matches only the value this replica read, so one
 * write wins and every replica returns the stored result.
 */
export const ensureGeneratedSetupToken = async (): Promise<string> => {
  const stored = await findStoredToken();
  const existing = stored ? decryptToken(stored) : null;
  if (existing) return existing;

  const encryptedToken = symmetricEncrypt(randomBytes(GENERATED_TOKEN_BYTES).toString("hex"), ENCRYPTION_KEY);
  if (stored) {
    await prisma.instanceSetupToken.updateMany({
      where: { id: INSTANCE_SETUP_ID, encryptedToken: stored },
      data: { encryptedToken, createdAt: new Date() },
    });
  } else {
    await prisma.instanceSetupToken.createMany({
      data: [{ id: INSTANCE_SETUP_ID, encryptedToken }],
      skipDuplicates: true,
    });
  }

  const winner = await findStoredToken();
  const token = winner ? decryptToken(winner) : null;
  // Setup finished meanwhile and removed the row, or a replica with another ENCRYPTION_KEY won.
  if (!token) throw new Error("The generated setup token could not be read back");
  return token;
};

/** Remove a generated token that outlived setup. {@link writeInstanceSetupMarker} removes it as setup ends. */
export const deleteGeneratedSetupToken = async (): Promise<void> => {
  await prisma.instanceSetupToken.deleteMany({ where: { id: INSTANCE_SETUP_ID } });
};
