import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { countDirectoryAttributeKeysForCap } from "./attribute-key-cap";
import { ContactAttributeKeyLimitError, createContactAttributeKey } from "./contact-attribute-keys";
import { upsertDirectoryContactsBulk } from "./directory-contact-bulk-upsert";

/**
 * ENG-7746: a contact directory's attribute key cap holds under concurrency. The single-key create and
 * the bulk upsert both count the directory's keys in their transaction; without one lock serializing the
 * writers, each would count the same keys and all of them would pass. Real PostgreSQL, since the
 * decision is the database's.
 */

const CAP = 20;
const RACERS = 12;
// A race is all but certain to overlap in one of several rounds, not in every one.
const ROUNDS = 5;

let organizationId = "";

beforeEach(async () => {
  await resetDb();
  organizationId = (await prisma.organization.create({ data: { name: "Key Cap Org" } })).id;
});

/** A directory one key short of `CAP`, its matching key among them. */
const nearlyFullDirectory = async () => {
  const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(
    organizationId,
    `Capped ${createId()}`
  );
  await prisma.contactAttributeKey.createMany({
    data: [
      { key: "email", directoryId, workspaceId },
      ...Array.from({ length: CAP - 2 }, (_, index) => ({
        key: `filler_${index}`,
        directoryId,
        workspaceId,
      })),
    ],
  });
  return { workspaceId, directoryId };
};

const keysOf = (directoryId: string) => prisma.contactAttributeKey.count({ where: { directoryId } });

const createKey = (workspaceId: string, key: string) =>
  createContactAttributeKey({ workspaceId, key }, { maxKeys: CAP }).then(
    () => "created" as const,
    (error: unknown) => {
      if (error instanceof ContactAttributeKeyLimitError) return "refused" as const;
      throw error;
    }
  );

const bulkWithNewKey = (workspaceId: string, directoryId: string, key: string) =>
  upsertDirectoryContactsBulk({
    directory: { id: directoryId, matchingKey: "email" },
    workspaceId,
    rows: [
      {
        attributes: [
          { attributeKey: { key: "email" }, value: `${key}@example.com` },
          { attributeKey: { key }, value: "v" },
        ],
      },
    ],
    maxAttributeKeys: CAP,
  }).then((result) => {
    if (result.ok) return "created" as const;
    // Only the cap's refusal counts as losing the race; any other refusal is a bug the test must surface.
    if (result.refusal.reason === "too_many_keys") return "refused" as const;
    throw new Error(`unexpected bulk refusal: ${JSON.stringify(result.refusal)}`);
  });

describe("the attribute key cap under concurrent writers", () => {
  test("of several creates racing for the last free key, exactly one gets it", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const { workspaceId, directoryId } = await nearlyFullDirectory();

      const outcomes = await Promise.all(
        Array.from({ length: RACERS }, (_, index) => createKey(workspaceId, `racer_${index}`))
      );

      expect(outcomes.filter((outcome) => outcome === "created")).toHaveLength(1);
      expect(await keysOf(directoryId)).toBe(CAP);
    }
  });

  test("a create started while another writer holds the cap lock and takes the last key is refused", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();
    let competitor: Promise<"created" | "refused"> | undefined;

    // The holder takes the cap lock the creates take, at CAP - 1 keys, and adds the last one; the
    // competitor starts only once the holder has the lock, and the holder commits only once the
    // competitor waits on it, so the competitor's count runs after the commit, deterministically.
    await prisma.$transaction(
      async (tx) => {
        expect(await countDirectoryAttributeKeysForCap(tx, directoryId)).toBe(CAP - 1);
        await tx.contactAttributeKey.create({ data: { key: "holder", directoryId, workspaceId } });
        competitor = createKey(workspaceId, "competitor");
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await competitor).toBe("refused");
    expect(await keysOf(directoryId)).toBe(CAP);
  });

  test("bulk upserts and creates racing for the last free key never take the directory past the cap", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();

    const outcomes = await Promise.all(
      Array.from({ length: RACERS }, (_, index) =>
        index % 2 === 0
          ? bulkWithNewKey(workspaceId, directoryId, `bulk_${index}`)
          : createKey(workspaceId, `single_${index}`)
      )
    );

    expect(outcomes.filter((outcome) => outcome === "created")).toHaveLength(1);
    expect(await keysOf(directoryId)).toBe(CAP);
  });

  test("a bulk upsert adding a key another writer took the last slot with goes through", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();
    let bulk: Promise<"created" | "refused"> | undefined;

    // The other writer holds the cap lock and creates the key; the bulk, started meanwhile, read the
    // directory before that commit and so planned the key as new.
    await prisma.$transaction(
      async (tx) => {
        expect(await countDirectoryAttributeKeysForCap(tx, directoryId)).toBe(CAP - 1);
        await tx.contactAttributeKey.create({ data: { key: "shared", directoryId, workspaceId } });
        bulk = bulkWithNewKey(workspaceId, directoryId, "shared");
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    // The key exists once the bulk holds the lock, so the batch adds none and the cap isn't reached.
    expect(await bulk).toBe("created");
    expect(await keysOf(directoryId)).toBe(CAP);
  });
});

/** A bulk upsert of one contact with `attribute` beside its email, with or without a key cap. */
const bulkWith = (
  workspaceId: string,
  directoryId: string,
  attribute: { attributeKey: { key: string; name?: string }; value: string },
  maxAttributeKeys?: number
) =>
  upsertDirectoryContactsBulk({
    directory: { id: directoryId, matchingKey: "email" },
    workspaceId,
    rows: [
      { attributes: [{ attributeKey: { key: "email" }, value: `${createId()}@example.com` }, attribute] },
    ],
    ...(maxAttributeKeys === undefined ? {} : { maxAttributeKeys }),
  });

/**
 * Another writer creates, under the directory's key lock, a key the bulk planned as new from a read taken
 * before; the bulk started meanwhile and runs once that commits.
 */
const racingKeyCreate = async (
  directoryId: string,
  workspaceId: string,
  key: { key: string; name: string; dataType: "string" | "number" },
  bulk: () => ReturnType<typeof upsertDirectoryContactsBulk>
) => {
  let result: ReturnType<typeof upsertDirectoryContactsBulk> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await countDirectoryAttributeKeysForCap(tx, directoryId);
      await tx.contactAttributeKey.create({ data: { ...key, directoryId, workspaceId } });
      result = bulk();
      await waitForBlockOn(tx);
    },
    { timeout: 25_000, maxWait: 25_000 }
  );
  return result;
};

describe("a bulk upsert adding a key another writer created meanwhile", () => {
  // With a cap the bulk takes the key lock and re-reads; without one, the unlocked-writer cases below
  // cover the same race through the key INSERT.
  test("refuses a value the created key's type can't store, and writes nothing", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();

    const result = await racingKeyCreate(
      directoryId,
      workspaceId,
      { key: "score", name: "Score", dataType: "number" },
      () => bulkWith(workspaceId, directoryId, { attributeKey: { key: "score" }, value: "abc" }, CAP)
    );

    expect(result).toMatchObject({ ok: false, refusal: { reason: "invalid_values" } });
    expect(await prisma.contact.count({ where: { directoryId } })).toBe(0);
  });

  test("keeps the created key's name when the row sends none", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();

    const result = await racingKeyCreate(
      directoryId,
      workspaceId,
      { key: "plan", name: "Plan tier", dataType: "string" },
      () => bulkWith(workspaceId, directoryId, { attributeKey: { key: "plan" }, value: "pro" }, CAP)
    );

    expect(result).toMatchObject({ ok: true });
    expect(
      await prisma.contactAttributeKey.findFirstOrThrow({ where: { directoryId, key: "plan" } })
    ).toMatchObject({ name: "Plan tier" });
  });
});

/**
 * A writer that doesn't take the directory's key lock (the app's key create, v1, CSV, the SDK) inserts the
 * key without committing; the bulk, started meanwhile, finds it in no read and plans it as new, then waits
 * on the key's unique index at its INSERT until that commits.
 */
const unlockedKeyCreate = async (
  directoryId: string,
  workspaceId: string,
  key: { key: string; name: string; dataType: "string" | "number" },
  bulk: () => ReturnType<typeof upsertDirectoryContactsBulk>
) => {
  let result: ReturnType<typeof upsertDirectoryContactsBulk> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await tx.contactAttributeKey.create({ data: { ...key, directoryId, workspaceId } });
      result = bulk();
      await waitForBlockOn(tx);
    },
    { timeout: 25_000, maxWait: 25_000 }
  );
  return result;
};

describe("a bulk upsert adding a key a writer outside the key lock created meanwhile", () => {
  test("refuses a value the created key's type can't store, and writes nothing", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();

    const result = await unlockedKeyCreate(
      directoryId,
      workspaceId,
      { key: "score", name: "Score", dataType: "number" },
      () => bulkWith(workspaceId, directoryId, { attributeKey: { key: "score" }, value: "abc" })
    );

    expect(result).toMatchObject({
      ok: false,
      refusal: { reason: "invalid_values", issues: [{ key: "score", dataType: "number" }] },
    });
    expect(await prisma.contact.count({ where: { directoryId } })).toBe(0);
  });

  test("stores a value the created key's type takes with that type, and keeps its name", async () => {
    const { workspaceId, directoryId } = await nearlyFullDirectory();

    // "5" reads as a number to the batch; the key was created as text.
    const result = await unlockedKeyCreate(
      directoryId,
      workspaceId,
      { key: "code", name: "Code", dataType: "string" },
      () => bulkWith(workspaceId, directoryId, { attributeKey: { key: "code" }, value: "5" })
    );

    expect(result).toMatchObject({ ok: true });
    const key = await prisma.contactAttributeKey.findFirstOrThrow({ where: { directoryId, key: "code" } });
    expect(key).toMatchObject({ name: "Code", dataType: "string" });
    expect(
      await prisma.contactAttribute.findFirstOrThrow({ where: { attributeKeyId: key.id } })
    ).toMatchObject({ value: "5", valueNumber: null });
  });
});
