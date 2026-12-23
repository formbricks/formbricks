import { Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { unlinkWorkspaceFromContactDirectory } from "@/modules/ee/contacts/directories/lib/directory-workspace-links";
import * as attributeKeys from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import * as bulkAttributes from "@/modules/ee/contacts/lib/directory-contact-bulk-sql";
import {
  IdentifyAttributeWriteConflictError,
  createIdentifyAttributeWriter,
} from "@/modules/ee/contacts/lib/identify-attribute-writes";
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
  return { workspaceId, directoryId, organizationId: organization.id };
};

// A blocker, identify and a queued directory edit can fill Prisma's application pool.
const lockMonitor = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
afterAll(async () => {
  await lockMonitor.end();
});

const waitForWaiter = async (blockerPid: number): Promise<number> => {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const {
      rows: [waiting],
    } = await lockMonitor.query<{ pid: number }>(
      "SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
      [blockerPid]
    );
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

test("returns a conflict while management holds the contact lock during user ID reassignment", async () => {
  const { workspaceId } = await createIdentifyWorkspace();
  const { state } = await updateUser(workspaceId, USER_ID, "desktop", { plan: "initial" });
  const contactId = state.data?.contactId;
  if (!contactId) throw new Error("Identify did not return a contact ID");
  const userAttribute = await prisma.contactAttribute.findFirstOrThrow({
    where: { contactId, attributeKey: { key: "userId" } },
  });
  const changed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const competitor = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ${contactId} FOR NO KEY UPDATE`;
      await tx.contactAttribute.update({
        where: { id: userAttribute.id },
        data: { value: "different-user" },
      });
      changed.resolve();
      await release.promise;
    },
    { timeout: 25_000 }
  );
  const { warn } = watchRetry();
  try {
    await Promise.race([
      changed.promise,
      competitor.then(() => {
        throw new Error("The competitor ended before Identify checked the contact");
      }),
    ]);
    await expect(updateUser(workspaceId, USER_ID, "desktop", { plan: "new" })).rejects.toThrow(
      IdentifyAttributeWriteConflictError
    );
  } finally {
    release.resolve();
    await competitor;
  }
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ reason: "lock_timeout" }),
    "Retrying identify attribute transaction"
  );
  expect(
    await prisma.contactAttribute.findMany({
      where: { contactId },
      orderBy: { attributeKey: { key: "asc" } },
      select: { value: true },
    })
  ).toEqual([{ value: "initial" }, { value: "different-user" }]);
});

test("does not write onto a contact whose user ID was reassigned after Identify read it", async () => {
  const { workspaceId } = await createIdentifyWorkspace();
  const { state } = await updateUser(workspaceId, USER_ID, "desktop", { plan: "initial" });
  const contactId = state.data?.contactId ?? "";
  const readKeys = attributeKeys.getContactAttributeKeysOfDirectory;
  // Identify reads the contact first and the keys second, so this lands between its read and its write.
  const reassign = vi
    .spyOn(attributeKeys, "getContactAttributeKeysOfDirectory")
    .mockImplementation(async (directoryId) => {
      await prisma.contactAttribute.updateMany({
        where: { contactId, attributeKey: { key: "userId" } },
        data: { value: "different-user" },
      });
      return readKeys(directoryId);
    });

  await expect(updateUser(workspaceId, USER_ID, "desktop", { plan: "new" })).rejects.toThrow(
    IdentifyAttributeWriteConflictError
  );

  expect(reassign).toHaveBeenCalled();
  expect(
    await prisma.contactAttribute.findFirst({
      where: { contactId, attributeKey: { key: "plan" } },
      select: { value: true },
    })
  ).toEqual({ value: "initial" });
});

test("writes a disjoint attribute while management holds the same contact lock", async () => {
  const { workspaceId } = await createIdentifyWorkspace();
  const { state } = await updateUser(workspaceId, USER_ID, "desktop", { plan: "initial", region: "old" });
  const contactId = state.data?.contactId;
  if (!contactId) throw new Error("Identify did not return a contact ID");
  const region = await prisma.contactAttribute.findFirstOrThrow({
    where: { contactId, attributeKey: { key: "region" } },
  });
  const { warn } = watchRetry();

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ${contactId} FOR NO KEY UPDATE`;
    await tx.contactAttribute.update({ where: { id: region.id }, data: { value: "new" } });
    await updateUser(workspaceId, USER_ID, "desktop", { plan: "pro" });
  });

  expect(warn).not.toHaveBeenCalledWith(expect.anything(), "Retrying identify attribute transaction");
  expect(
    await prisma.contactAttribute.findMany({
      where: { contactId, attributeKey: { key: { in: ["plan", "region"] } } },
      orderBy: { attributeKey: { key: "asc" } },
      select: { value: true },
    })
  ).toEqual([{ value: "pro" }, { value: "new" }]);
});

describe("identify retries a rolled-back attribute write (ENG-3728)", () => {
  const holdLastAttribute = async (addEmptyAttribute = false) => {
    const { workspaceId, directoryId, organizationId } = await createIdentifyWorkspace();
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
      directoryId,
      organizationId,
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

  test("lets a bulk definition rename commit while Identify waits on a contact value", async () => {
    const held = await holdLastAttribute();
    const { warn } = watchRetry();
    const identify = held.identify();
    try {
      await waitForWaiter(held.blockerPid);
      await prisma.$transaction(async (tx) => {
        // Make the test fail promptly if Identify still holds a conflicting definition lock.
        await tx.$queryRaw`SELECT set_config('lock_timeout', '1s', true)`;
        await bulkAttributes.upsertAttributeKeysInBatches(
          tx,
          new Map(
            ["attr_a", "attr_b", "userId"].map((key) => [
              key,
              { key, name: `Renamed ${key}`, dataType: "string", rename: true },
            ])
          ),
          held.workspaceId,
          held.directoryId,
          new Map()
        );
      });
    } finally {
      await held.releaseBlocker();
      await identify;
    }
    expect(warn).not.toHaveBeenCalledWith(expect.anything(), "Retrying identify attribute transaction");
    expect(await readValues(held.contactId)).toEqual(["from identify", "from identify"]);
    expect(
      await prisma.contactAttributeKey.count({
        where: { directoryId: held.directoryId, name: { startsWith: "Renamed " } },
      })
    ).toBe(3);
  });

  test("lets the shared custom-key editor commit while Identify waits on a value", async () => {
    const held = await holdLastAttribute();
    const key = await prisma.contactAttributeKey.findUniqueOrThrow({
      where: { directoryId_key: { directoryId: held.directoryId, key: held.blockedKey } },
    });
    const identify = held.identify();
    try {
      await waitForWaiter(held.blockerPid);
      await expect(
        attributeKeys.updateContactAttributeKey(key.id, held.workspaceId, { description: "Updated" })
      ).resolves.toMatchObject({ description: "Updated" });
    } finally {
      await held.releaseBlocker();
      await identify;
    }
    expect(await readValues(held.contactId)).toEqual(["from identify", "from identify"]);
  }, 7_000);

  test("rolls back the batch when an attribute type changes while Identify waits on a value", async () => {
    const held = await holdLastAttribute();
    const identify = held.identify().catch((error: unknown) => error);
    try {
      await waitForWaiter(held.blockerPid);
      await prisma.contactAttributeKey.update({
        where: { directoryId_key: { directoryId: held.directoryId, key: held.blockedKey } },
        data: { dataType: "number" },
      });
    } finally {
      await held.releaseBlocker();
    }
    expect(await identify).toBeInstanceOf(IdentifyAttributeWriteConflictError);
    expect(await readValues(held.contactId)).toEqual(["initial", "initial"]);
  });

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

  test("retries a PostgreSQL statement cancellation once", async () => {
    const { workspaceId, directoryId } = await createIdentifyWorkspace();
    const { state } = await updateUser(workspaceId, USER_ID, "desktop");
    const writer = createIdentifyAttributeWriter({
      contactId: state.data?.contactId ?? "",
      userId: USER_ID,
      workspaceId,
      directoryId,
      storedAttributes: [],
    });
    const { warn } = watchRetry();
    const write = vi.fn(async (tx: Prisma.TransactionClient, retrying: boolean) => {
      if (!retrying) {
        await tx.$queryRaw`SELECT set_config('statement_timeout', '30ms', true)`;
        await tx.$queryRaw`SELECT 1 FROM pg_sleep(0.2)`;
      }
      return retrying;
    });

    await expect(writer?.run("test.identify", write)).resolves.toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "statement_timeout" }),
      "Retrying identify attribute transaction"
    );
  });

  test.each([
    ["lock timeout", "55P03", "canceling statement due to lock timeout", true],
    ["deadlock", "40P01", "deadlock detected", true],
    ["statement timeout", "57014", "canceling statement due to statement timeout", false],
  ])("a %s on both attempts ends as a conflict only for contention", async (_, code, message, isConflict) => {
    const { workspaceId, directoryId } = await createIdentifyWorkspace();
    const { state } = await updateUser(workspaceId, USER_ID, "desktop");
    const writer = createIdentifyAttributeWriter({
      contactId: state.data?.contactId ?? "",
      userId: USER_ID,
      workspaceId,
      directoryId,
      storedAttributes: [],
    });
    watchRetry();
    const write = vi.fn((tx: Prisma.TransactionClient) =>
      tx.$executeRawUnsafe(`DO $$ BEGIN RAISE EXCEPTION '${message}' USING ERRCODE = '${code}'; END $$`)
    );

    const error = await writer?.run("test.identify", write).catch((reason: unknown) => reason);

    expect(write).toHaveBeenCalledTimes(2);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof IdentifyAttributeWriteConflictError).toBe(isConflict);
  });

  test("a sustained block uses one retry and leaves the whole attribute batch unchanged", async () => {
    const held = await holdLastAttribute();
    const { warn } = watchRetry();
    try {
      await expect(held.identify()).rejects.toThrow(IdentifyAttributeWriteConflictError);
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
  test("a directory can detach its workspace while Identify is waiting on a value", async () => {
    const held = await holdLastAttribute();
    const identify = held.identify().catch((error: unknown) => error);
    try {
      await waitForWaiter(held.blockerPid);
      await unlinkWorkspaceFromContactDirectory({
        organizationId: held.organizationId,
        directoryId: held.directoryId,
        workspaceId: held.workspaceId,
        targetedSurveys: "keep",
      });
    } finally {
      await held.releaseBlocker();
    }
    expect(await identify).toBeInstanceOf(ContactDirectoryMissingError);
    expect(await readValues(held.contactId)).toEqual(["initial", "initial"]);
  }, 7_000);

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
