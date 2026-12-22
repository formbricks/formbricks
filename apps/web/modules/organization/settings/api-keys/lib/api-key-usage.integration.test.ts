import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { resetDb } from "@/integration/reset-db";
import { createApiKey, getApiKeyWithPermissions } from "./api-key";
import { API_KEY_LAST_USED_WRITE_INTERVAL_MS, touchApiKeyLastUsed } from "./api-key-usage";

const createKey = async () => {
  const organization = await prisma.organization.create({ data: { name: "Key usage" } });
  const user = await prisma.user.create({ data: { name: "Issuer", email: "issuer@key-usage.test" } });
  return createApiKey(organization.id, user.id, {
    label: "Integration",
    organizationAccess: { accessControl: { read: true, write: false } },
  });
};

const setLastUsedAt = (id: string, lastUsedAt: Date | null) =>
  prisma.apiKey.update({ where: { id }, data: { lastUsedAt } });

const readLastUsedAt = async (id: string) =>
  (await prisma.apiKey.findUniqueOrThrow({ where: { id }, select: { lastUsedAt: true } })).lastUsedAt;

/** Spies on the write and collects its promises, so a test can wait for fire-and-forget writes. */
const recordWrites = () => {
  const writes: Promise<{ count: number }>[] = [];
  const original = prisma.apiKey.updateMany.bind(prisma.apiKey);
  const spy = vi.spyOn(prisma.apiKey, "updateMany").mockImplementation(((args: never) => {
    const write = original(args);
    writes.push(write);
    return write;
  }) as never);
  return {
    spy,
    rowsWritten: async () => (await Promise.all(writes)).reduce((total, { count }) => total + count, 0),
  };
};

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("touchApiKeyLastUsed", () => {
  test("records the first use of a key that was never used", async () => {
    const key = await createKey();
    const writes = recordWrites();

    touchApiKeyLastUsed({ id: key.id, lastUsedAt: null });

    expect(await writes.rowsWritten()).toBe(1);
    expect(await readLastUsedAt(key.id)).toBeInstanceOf(Date);
  });

  test("sends no query when the key was used within the interval", async () => {
    const key = await createKey();
    const recent = new Date(Date.now() - API_KEY_LAST_USED_WRITE_INTERVAL_MS / 3);
    await setLastUsedAt(key.id, recent);
    const writes = recordWrites();

    touchApiKeyLastUsed({ id: key.id, lastUsedAt: recent });

    expect(writes.spy).not.toHaveBeenCalled();
    expect(await readLastUsedAt(key.id)).toEqual(recent);
  });

  test("moves a stale timestamp forward", async () => {
    const key = await createKey();
    const stale = new Date(Date.now() - 2 * API_KEY_LAST_USED_WRITE_INTERVAL_MS);
    await setLastUsedAt(key.id, stale);
    const writes = recordWrites();

    touchApiKeyLastUsed({ id: key.id, lastUsedAt: stale });

    expect(await writes.rowsWritten()).toBe(1);
    expect((await readLastUsedAt(key.id))!.getTime()).toBeGreaterThan(stale.getTime());
  });

  test("twenty concurrent requests with the same stale key write the row once", async () => {
    const key = await createKey();
    const stale = new Date(Date.now() - 2 * API_KEY_LAST_USED_WRITE_INTERVAL_MS);
    await setLastUsedAt(key.id, stale);
    const writes = recordWrites();

    for (let request = 0; request < 20; request++) {
      // Every request read the same stale row before any write landed.
      touchApiKeyLastUsed({ id: key.id, lastUsedAt: stale });
    }

    expect(writes.spy).toHaveBeenCalledTimes(20);
    expect(await writes.rowsWritten()).toBe(1);
  });

  test("a request holding an older read never moves a fresher timestamp backwards", async () => {
    const key = await createKey();
    const fresh = new Date();
    await setLastUsedAt(key.id, fresh);
    const writes = recordWrites();

    // A request whose lookup ran before another request refreshed the row.
    touchApiKeyLastUsed({ id: key.id, lastUsedAt: null });

    expect(await writes.rowsWritten()).toBe(0);
    expect(await readLastUsedAt(key.id)).toEqual(fresh);
  });

  test("a failed write is logged and never reaches the caller", async () => {
    const failure = new Error("database unavailable");
    vi.spyOn(prisma.apiKey, "updateMany").mockRejectedValueOnce(failure);
    const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);

    expect(() => touchApiKeyLastUsed({ id: "key_missing", lastUsedAt: null })).not.toThrow();

    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        { errName: "Error", errStack: expect.any(String), apiKeyId: "key_missing" },
        "Failed to record API key usage"
      )
    );
  });
});

describe("getApiKeyWithPermissions", () => {
  test("authenticating with a real key records its use", async () => {
    const key = await createKey();
    const writes = recordWrites();

    const authenticated = await getApiKeyWithPermissions(key.actualKey);

    expect(authenticated?.id).toBe(key.id);
    expect(await writes.rowsWritten()).toBe(1);
    expect(await readLastUsedAt(key.id)).toBeInstanceOf(Date);
  });
});
