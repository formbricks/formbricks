import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import * as bulkAttributes from "@/modules/ee/contacts/lib/directory-contact-bulk-sql";
import { IdentifyAttributeWriteConflictError } from "@/modules/ee/contacts/lib/identify-attribute-writes";
import { updateUser } from "./update-user";

const USER_ID = "eng-3728-user";

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const createIdentifyWorkspace = async () => {
  const organization = await prisma.organization.create({ data: { name: "ENG-3728 org" } });
  const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organization.id);
  await prisma.contactAttributeKey.create({
    data: { key: "userId", name: "User ID", type: "default", directoryId },
  });
  return { workspaceId, directoryId };
};

const waitForWaiter = async (blockerPid: number): Promise<number> => {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const [waiting] = await prisma.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${blockerPid}::int = ANY(pg_blocking_pids(pid))
    `;
    if (waiting) return waiting.pid;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected a PostgreSQL session to be waiting on the lock");
};

const watchRetry = () => {
  const retried = Promise.withResolvers<void>();
  const warn = vi.spyOn(logger, "warn").mockImplementation((...args) => {
    if (args[1] === "Retrying identify attribute transaction") retried.resolve();
  });
  return { warn, retried: retried.promise };
};

describe("identify retries a rolled-back attribute write (ENG-3728)", () => {
  const holdLastAttribute = async (addEmptyAttribute = false) => {
    const { workspaceId, directoryId } = await createIdentifyWorkspace();
    const { state } = await updateUser(workspaceId, USER_ID, "desktop", {
      attr_a: "initial",
      attr_b: "initial",
    });
    const contactId = state.data?.contactId ?? "";
    // Use the last custom attribute in the lock order so the batch has another write to roll back.
    const blocked = await prisma.contactAttribute.findFirstOrThrow({
      where: {
        contactId,
        attributeKey: { key: { in: ["attr_a", "attr_b"] } },
      },
      orderBy: { attributeKeyId: "desc" },
      select: { id: true, attributeKey: { select: { key: true } } },
    });
    const acquired = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    let replacement: string | undefined;
    const blocker = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttribute" WHERE "id" = ${blocked.id} FOR UPDATE`;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        acquired.resolve(pid);
        await release.promise;
        if (replacement) {
          await tx.contactAttribute.update({ where: { id: blocked.id }, data: { value: replacement } });
        }
      },
      { timeout: 25_000 }
    );
    const blockerPid = await acquired.promise;
    const emptyAttribute = addEmptyAttribute
      ? await prisma.contactAttributeKey.create({
          data: { directoryId, key: "attr_c", name: "attr_c", dataType: "string" },
        })
      : undefined;
    return {
      contactId,
      workspaceId,
      blockerPid,
      emptyAttribute,

      blockedKey: blocked.attributeKey.key,
      identify: () =>
        updateUser(workspaceId, USER_ID, "desktop", {
          attr_a: "from identify",
          attr_b: "from identify",
          ...(emptyAttribute && { attr_c: "from identify" }),
        }),
      async releaseBlocker(value?: string) {
        replacement = value;
        release.resolve();
        await blocker;
      },
    };
  };

  const readValues = async (contactId: string) =>
    (
      await prisma.contactAttribute.findMany({
        where: { contactId, attributeKey: { key: { in: ["attr_a", "attr_b"] } } },
        orderBy: { attributeKey: { key: "asc" } },
        select: { value: true },
      })
    ).map(({ value }) => value);

  test("commits both values after a real PostgreSQL lock timeout and a fresh transaction", async () => {
    const held = await holdLastAttribute();
    const { warn, retried } = watchRetry();
    const identify = held.identify();
    try {
      await Promise.race([retried, identify]);
    } finally {
      await held.releaseBlocker();
    }

    await expect(identify).resolves.toMatchObject({ state: { data: { contactId: held.contactId } } });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "lock_timeout", operation: "updateAttributes.existingAttributes" }),
      "Retrying identify attribute transaction"
    );
    expect(await readValues(held.contactId)).toEqual(["from identify", "from identify"]);
  });

  test("a sustained block uses one retry and leaves the whole attribute batch unchanged", async () => {
    const held = await holdLastAttribute();
    const { warn } = watchRetry();
    try {
      await expect(held.identify()).rejects.toThrow(/lock timeout/i);
      expect(await readValues(held.contactId)).toEqual(["initial", "initial"]);
    } finally {
      await held.releaseBlocker();
    }
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "lock_timeout" }),
      "Retrying identify attribute transaction"
    );
  });

  test("a delayed retry preserves a competing write and rolls back the rest of its batch", async () => {
    const held = await holdLastAttribute();
    const { warn, retried } = watchRetry();
    const identify = held.identify();
    try {
      await Promise.race([retried, identify]);
    } finally {
      await held.releaseBlocker("from competitor");
    }

    await expect(identify).rejects.toThrow(IdentifyAttributeWriteConflictError);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "lock_timeout" }),
      "Retrying identify attribute transaction"
    );
    expect(await readValues(held.contactId)).toEqual(
      held.blockedKey === "attr_a" ? ["from competitor", "initial"] : ["initial", "from competitor"]
    );
  });
  test("refuses to retry a write into the directory after a workspace is unlinked", async () => {
    const held = await holdLastAttribute();
    const { warn } = watchRetry();
    const identify = held.identify().catch((error: unknown) => error);
    try {
      const identifyPid = await waitForWaiter(held.blockerPid);
      // Start unlinking before the first attempt releases its workspace lock.
      const unlink = Promise.resolve(
        prisma.workspace.update({ where: { id: held.workspaceId }, data: { contactDirectoryId: null } })
      );
      await waitForWaiter(identifyPid);
      const [, result] = await Promise.all([unlink, identify]);
      expect(result).toBeInstanceOf(ContactDirectoryMissingError);
    } finally {
      await held.releaseBlocker();
    }
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "lock_timeout" }),
      "Retrying identify attribute transaction"
    );
    expect(await readValues(held.contactId)).toEqual(["initial", "initial"]);
  });

  test("rolls back the retry when a missing attribute is inserted after the version check", async () => {
    const held = await holdLastAttribute(true);
    const attributeKeyId = held.emptyAttribute?.id ?? "";
    const originalUpsert = bulkAttributes.upsertAttributesInBatches;
    vi.spyOn(bulkAttributes, "upsertAttributesInBatches").mockImplementation(
      async (tx, rows, verifiedExistingIds) => {
        if (verifiedExistingIds) {
          await prisma.contactAttribute.create({
            data: { contactId: held.contactId, attributeKeyId, value: "from competitor" },
          });
        }
        return originalUpsert(tx, rows, verifiedExistingIds);
      }
    );

    const { retried } = watchRetry();
    const identify = held.identify();
    try {
      await Promise.race([retried, identify]);
    } finally {
      await held.releaseBlocker();
    }
    await expect(identify).rejects.toThrow(IdentifyAttributeWriteConflictError);
    expect(await readValues(held.contactId)).toEqual(["initial", "initial"]);
    expect(
      await prisma.contactAttribute.findUnique({
        where: { contactId_attributeKeyId: { contactId: held.contactId, attributeKeyId } },
        select: { value: true },
      })
    ).toEqual({ value: "from competitor" });
  });

  test("identify retries a lock timeout on a concurrently created key and writes onto that key", async () => {
    const { workspaceId } = await createIdentifyWorkspace();
    const { state } = await updateUser(workspaceId, USER_ID, "desktop");
    const contactId = state.data?.contactId ?? "";
    const competitorInserted = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const competitor = prisma.$transaction(
      async (tx) => {
        await tx.contactAttributeKey.create({
          data: { key: "plan", name: "Plan", type: "custom", dataType: "string", workspaceId },
        });
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        competitorInserted.resolve(pid);
        await release.promise;
      },
      { timeout: 25_000 }
    );

    const competitorPid = await competitorInserted.promise;
    const { warn, retried } = watchRetry();
    const identify = updateUser(workspaceId, USER_ID, "desktop", { plan: "pro" });
    try {
      await Promise.race([retried, identify]);
      await waitForWaiter(competitorPid);
    } finally {
      release.resolve();
      await competitor;
    }

    const result = await identify;
    expect(result.messages).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "lock_timeout", operation: "updateAttributes.newAttributeKeys" }),
      "Retrying identify attribute transaction"
    );
    const planKeys = await prisma.contactAttributeKey.findMany({ where: { workspaceId, key: "plan" } });
    expect(planKeys).toHaveLength(1);
    const value = await prisma.contactAttribute.findUnique({
      where: { contactId_attributeKeyId: { contactId, attributeKeyId: planKeys[0].id } },
      select: { value: true },
    });
    expect(value?.value).toBe("pro");
  });
});
