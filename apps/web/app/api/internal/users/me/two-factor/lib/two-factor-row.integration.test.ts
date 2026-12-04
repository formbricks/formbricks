import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import {
  clearInertTwoFactorRow,
  finishTwoFactorRemoval,
  lockUser,
  settleFailedConfirmation,
  settleFailedTurnOn,
  turnOnForSignIn,
} from "./two-factor-row";

/**
 * The three writes that decide from both the user's 2FA flag and the `TwoFactor` row, against real Postgres:
 * a start-over (clear a verified row while 2FA is off), a confirmation (set the flag while the verified row
 * exists) and the end of a removal (turn the flag off unless a verified row is there). Each takes the user's
 * row first, so none acts on a state another has just changed: 2FA never ends up on with no verified row.
 * The side that holds the lock takes the helpers' own `lockUser` and starts the helper before its own
 * writes, so the only thing the helper can wait on is that lock: weakening it to a mode that doesn't
 * conflict with itself (`FOR SHARE`, `FOR KEY SHARE`) fails the waits.
 */
const LEGACY = { twoFactorSecret: "legacy-secret", backupCodes: "legacy-codes" };

const seed = async (
  twoFactorEnabled: boolean,
  verified: boolean | null,
  legacy: { twoFactorSecret: string | null; backupCodes: string | null } = LEGACY
) => {
  const user = await prisma.user.create({
    data: {
      email: `row-${Math.random().toString(36).slice(2)}@example.com`,
      name: "Row",
      emailVerified: true,
      twoFactorEnabled,
      ...legacy,
    },
  });
  if (verified !== null) {
    await prisma.twoFactor.create({
      data: { userId: user.id, secret: "s", backupCodes: "b", verified, lastAcceptedStep: 1 },
    });
  }
  return user.id;
};

const state = async (userId: string) => ({
  user: await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { twoFactorEnabled: true, twoFactorSecret: true, backupCodes: true },
  }),
  row: await prisma.twoFactor.findUnique({ where: { userId }, select: { verified: true } }),
});

beforeEach(async () => {
  await resetDb();
});

type TTx = Prisma.TransactionClient;

/**
 * Holds the user's row lock (`before` runs under it), starts `competing`, which must wait for that lock,
 * and once it does runs `whileHeld`, then commits. The competing helper is joined after the holding
 * transaction ends, failed or not, so it never writes after the test and its rejection is never unhandled.
 */
const raceHeldUser = async <T>(
  userId: string,
  {
    before,
    competing,
    whileHeld,
  }: {
    before?: (tx: TTx) => Promise<unknown>;
    competing: () => Promise<T>;
    whileHeld?: (tx: TTx) => Promise<unknown>;
  }
): Promise<T> => {
  let started: Promise<T> | undefined;
  try {
    await prisma.$transaction(
      async (tx) => {
        await lockUser(tx, userId);
        await before?.(tx);
        started = competing();
        // Joined below; this only keeps a rejection while the lock is held from going unhandled.
        started.catch(() => undefined);
        await waitForBlockOn(tx);
        await whileHeld?.(tx);
      },
      { timeout: 15_000 }
    );
  } catch (error) {
    await started?.catch(() => undefined);
    throw error;
  }
  if (!started) throw new Error("the competing helper never started");
  return started;
};

describe("clearInertTwoFactorRow", () => {
  test("clears a verified row while 2FA is off, even one that accepted a code", async () => {
    const userId = await seed(false, true);
    expect(await clearInertTwoFactorRow(userId)).toBe(true);
    expect((await state(userId)).row).toBeNull();
  });

  test.each([
    ["2FA is on", true, true],
    ["the row is pending", false, false],
  ])("keeps the row when %s", async (_name, enabled, verified) => {
    const userId = await seed(enabled, verified);
    expect(await clearInertTwoFactorRow(userId)).toBe(false);
    expect((await state(userId)).row).toEqual({ verified });
  });

  test("waits for a confirmation that holds the user, then keeps the row it turned on", async () => {
    const userId = await seed(false, true);

    const cleared = await raceHeldUser(userId, {
      competing: () => clearInertTwoFactorRow(userId),
      whileHeld: (tx) => tx.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } }),
    });

    expect(cleared).toBe(false);
    expect(await state(userId)).toMatchObject({ user: { twoFactorEnabled: true }, row: { verified: true } });
  });
});

describe("turnOnForSignIn", () => {
  test("sets the flag and clears the old setup columns while the verified row exists", async () => {
    const userId = await seed(false, true);
    expect(await turnOnForSignIn(userId)).toBe("on");
    expect((await state(userId)).user).toEqual({
      twoFactorEnabled: true,
      twoFactorSecret: null,
      backupCodes: null,
    });
  });

  test.each([
    ["no row", null, "missing"],
    ["a pending row", false, "pending"],
  ])("leaves the flag off with %s", async (_name, verified, outcome) => {
    const userId = await seed(false, verified);
    expect(await turnOnForSignIn(userId)).toBe(outcome);
    expect((await state(userId)).user.twoFactorEnabled).toBe(false);
  });

  // Better Auth set the flag, then an SSO recovery removed the row before the flag could be backed by it.
  test("turns a flag set over a removed setup back off, and says it is missing", async () => {
    const userId = await seed(true, null, { twoFactorSecret: null, backupCodes: null });
    expect(await turnOnForSignIn(userId)).toBe("missing");
    expect((await state(userId)).user.twoFactorEnabled).toBe(false);
  });

  test("waits for a start-over that holds the user, then leaves 2FA off once the row is gone", async () => {
    const userId = await seed(false, true);

    const turnedOn = await raceHeldUser(userId, {
      before: (tx) => tx.twoFactor.deleteMany({ where: { userId } }),
      competing: () => turnOnForSignIn(userId),
    });

    expect(turnedOn).toBe("missing");
    expect(await state(userId)).toMatchObject({ user: { twoFactorEnabled: false }, row: null });
  });
});

describe("finishTwoFactorRemoval", () => {
  test("turns 2FA off and clears the old setup columns once the row is gone", async () => {
    // A confirmation set the flag between Better Auth's flag write and its row delete.
    const userId = await seed(true, null);
    await finishTwoFactorRemoval(userId);
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: null,
    });
  });

  test("leaves 2FA on while a verified row is there", async () => {
    const userId = await seed(true, true);
    await finishTwoFactorRemoval(userId);
    expect(await state(userId)).toMatchObject({ user: { twoFactorEnabled: true }, row: { verified: true } });
  });

  test("waits for a confirmation that holds the user while the row goes, then turns 2FA off", async () => {
    const userId = await seed(false, true);

    // A confirmation sets the flag (under the lock) and Better Auth's disable deletes the row (without it),
    // folded into one transaction.
    await raceHeldUser(userId, {
      competing: () => finishTwoFactorRemoval(userId),
      whileHeld: async (tx) => {
        await tx.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
        await tx.twoFactor.deleteMany({ where: { userId } });
      },
    });

    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: null,
    });
  });

  test("clears the columns with 2FA off beside a verified row whose delete failed", async () => {
    const userId = await seed(false, true);
    await finishTwoFactorRemoval(userId);
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: { verified: true },
    });
  });

  test("clears the columns and keeps 2FA off with a pending row", async () => {
    const userId = await seed(false, false);
    await finishTwoFactorRemoval(userId);
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: { verified: false },
    });
  });
});

describe("settleFailedTurnOn", () => {
  test("puts the verified row back to pending while 2FA is off, keeping the step its code claimed", async () => {
    const userId = await seed(false, true);
    expect(await settleFailedTurnOn(userId)).toBe("pending");
    expect((await state(userId)).row).toEqual({ verified: false });
    // The code that confirmed can't confirm again; only a later one can.
    expect(
      await prisma.twoFactor.findUniqueOrThrow({ where: { userId }, select: { lastAcceptedStep: true } })
    ).toEqual({ lastAcceptedStep: 1 });
  });

  test("reports 2FA on when the flag is already set, clearing the old setup columns", async () => {
    const userId = await seed(true, true);
    expect(await settleFailedTurnOn(userId)).toBe("on");
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: true, twoFactorSecret: null, backupCodes: null },
      row: { verified: true },
    });
  });

  test("waits for a confirmation that holds the user and turns 2FA on, then keeps its verified row", async () => {
    const userId = await seed(false, true);

    const settled = await raceHeldUser(userId, {
      competing: () => settleFailedTurnOn(userId),
      whileHeld: (tx) => tx.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } }),
    });

    expect(settled).toBe("on");
    expect(await state(userId)).toMatchObject({ user: { twoFactorEnabled: true }, row: { verified: true } });
  });

  test("turns a flag left over a removed setup back off, and says it is missing", async () => {
    const userId = await seed(true, null, { twoFactorSecret: null, backupCodes: null });
    expect(await settleFailedTurnOn(userId)).toBe("missing");
    expect((await state(userId)).user.twoFactorEnabled).toBe(false);
  });

  test("says the setup is missing when the row is gone, changing nothing", async () => {
    const userId = await seed(false, null);
    expect(await settleFailedTurnOn(userId)).toBe("missing");
    expect((await state(userId)).user.twoFactorEnabled).toBe(false);
  });
});

describe("settleFailedConfirmation", () => {
  test("turns 2FA back off when it is on with only a pending row, keeping the row", async () => {
    const userId = await seed(true, false, { twoFactorSecret: null, backupCodes: null });
    expect(await settleFailedConfirmation(userId)).toBe("undone");
    expect(await state(userId)).toMatchObject({
      user: { twoFactorEnabled: false },
      row: { verified: false },
    });
  });

  // A 6.2 setup written beside a 6.3 pending row during a mixed rollout: a live factor, so 2FA stays on.
  test.each([
    ["an old secret", { twoFactorSecret: "legacy-secret", backupCodes: null }],
    ["old backup codes", { twoFactorSecret: null, backupCodes: "legacy-codes" }],
    ["both", LEGACY],
  ])("leaves 2FA on over a pending row beside %s", async (_name, legacy) => {
    const userId = await seed(true, false, legacy);
    expect(await settleFailedConfirmation(userId)).toBe("unchanged");
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: true, ...legacy },
      row: { verified: false },
    });
  });

  // An SSO recovery removed the setup while Better Auth confirmed it: no code can pass sign-in's challenge.
  test("turns 2FA back off with no row and no old setup", async () => {
    const userId = await seed(true, null, { twoFactorSecret: null, backupCodes: null });
    expect(await settleFailedConfirmation(userId)).toBe("undone");
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null },
      row: null,
    });
  });

  test("leaves 2FA on for an account set up before 6.3, with no row at all", async () => {
    const userId = await seed(true, null);
    expect(await settleFailedConfirmation(userId)).toBe("unchanged");
    expect(await state(userId)).toEqual({
      user: { twoFactorEnabled: true, twoFactorSecret: "legacy-secret", backupCodes: "legacy-codes" },
      row: null,
    });
  });

  // No old setup either: only the flag's own guard keeps this from counting as an undo.
  test("changes nothing when 2FA is off with a pending row: none of Better Auth's writes landed", async () => {
    const userId = await seed(false, false, { twoFactorSecret: null, backupCodes: null });
    expect(await settleFailedConfirmation(userId)).toBe("unchanged");
    expect(await state(userId)).toMatchObject({
      user: { twoFactorEnabled: false },
      row: { verified: false },
    });
  });

  test("waits for a confirmation that holds the user and marks the row verified, then keeps 2FA on", async () => {
    const userId = await seed(true, false);

    const settled = await raceHeldUser(userId, {
      competing: () => settleFailedConfirmation(userId),
      whileHeld: (tx) => tx.twoFactor.update({ where: { userId }, data: { verified: true } }),
    });

    expect(settled).toBe("confirmed");
    expect(await state(userId)).toMatchObject({ user: { twoFactorEnabled: true }, row: { verified: true } });
  });

  test("reports a verified row as confirmed, changing nothing", async () => {
    const userId = await seed(false, true);
    expect(await settleFailedConfirmation(userId)).toBe("confirmed");
    expect(await state(userId)).toMatchObject({ user: { twoFactorEnabled: false }, row: { verified: true } });
  });
});
