import { beforeEach, describe, expect, test, vi } from "vitest";
import { createDirectoryContact, updateDirectoryContact } from "./directory-contact-writes";

vi.mock("server-only", () => ({}));

/** Every statement the update sends, in order, with the SQL of raw ones. */
const statements: string[] = [];
/** Every raw statement, with the values it bound. */
const raw: { sql: string; values: unknown[] }[] = [];

const sqlOf = (strings: TemplateStringsArray): string => strings.join("?").replaceAll(/\s+/g, " ").trim();

const updatedAt = new Date("2026-01-01T00:00:00.000Z");
let keys: { id: string; key: string; dataType: "string" | "number" | "date" }[] = [];

const tx = {
  $queryRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    statements.push(sqlOf(strings));
    raw.push({ sql: sqlOf(strings), values });
    return Promise.resolve([{ updatedAt }]);
  }),
  $executeRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    statements.push(sqlOf(strings));
    raw.push({ sql: sqlOf(strings), values });
    return Promise.resolve(1);
  }),
  contact: {
    create: vi.fn((_args: unknown) => {
      statements.push("contact.create");
      return Promise.resolve({ id: "c-new" });
    }),
    findFirst: vi.fn(() => {
      statements.push("contact.findFirst");
      return Promise.resolve(null);
    }),
    update: vi.fn(() => {
      statements.push("contact.update");
      return Promise.resolve({ id: "c1" });
    }),
  },
  contactAttributeKey: {
    findMany: vi.fn(() => {
      statements.push("contactAttributeKey.findMany");
      return Promise.resolve(keys);
    }),
  },
  contactAttribute: {
    deleteMany: vi.fn(() => {
      statements.push("contactAttribute.deleteMany");
      return Promise.resolve({ count: 0 });
    }),
    upsert: vi.fn(() => {
      statements.push("contactAttribute.upsert");
      return Promise.resolve({});
    }),
  },
};

vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  withWorkspaceDirectory: async (_workspaceId: string, write: (t: typeof tx) => Promise<unknown>) =>
    write(tx),
}));

const directory = { id: "dir-1", matchingKey: "email" as const };

const update = (attributes: Record<string, string | number | null>, stored: Record<string, string> = {}) =>
  updateDirectoryContact({
    directory,
    workspaceId: "ws-1",
    contactId: "c1",
    attributes,
    read: () =>
      Promise.resolve({
        attributes: Object.entries(stored).map(([key, value]) => ({ attributeKey: { key }, value })),
      }),
  });

/** `count` string keys `k0`…, each with a value. */
const manyValues = (count: number): Record<string, string> => {
  keys = Array.from({ length: count }, (_, i) => ({ id: `key-${i}`, key: `k${i}`, dataType: "string" }));
  return Object.fromEntries(keys.map(({ key }, i) => [key, `v${i}`]));
};

/** The `INSERT INTO "ContactAttribute"` statements sent, with what they bound. */
const attributeInserts = () => raw.filter(({ sql }) => sql.includes('INSERT INTO "ContactAttribute"'));

describe("updateDirectoryContact", () => {
  beforeEach(() => {
    statements.length = 0;
    raw.length = 0;
    vi.clearAllMocks();
  });

  test("writes any number of values in the same number of statements", async () => {
    const one = manyValues(1);
    await update(one);
    const forOne = statements.length;
    const insertsForOne = attributeInserts();
    statements.length = 0;
    raw.length = 0;

    const many = manyValues(250);
    await update(many);

    expect(statements).toHaveLength(forOne);
    expect(tx.contactAttribute.upsert).not.toHaveBeenCalled();
    // One insert each time, binding every submitted value (the `value` column is the fifth array bound;
    // rows go in attribute-key order, so the values are compared as a set).
    for (const [inserts, sent] of [
      [insertsForOne, one],
      [attributeInserts(), many],
    ] as const) {
      expect(inserts).toHaveLength(1);
      expect([...(inserts[0].values[4] as string[])].sort()).toEqual(Object.values(sent).sort());
    }
  });

  test("a replay of only legacy values neither checks for conflicts nor touches the contact", async () => {
    const attributes = { userId: "x".repeat(501), email: "y".repeat(501), plan: "z".repeat(501) };

    expect((await update(attributes, attributes)).ok).toBe(true);
    expect(tx.contact.findFirst).not.toHaveBeenCalled();
    expect(tx.contact.update).not.toHaveBeenCalled();
    expect(attributeInserts()).toEqual([]);
  });

  test("refuses a new overlong identity before writing other attributes", async () => {
    const result = await update({ userId: "x".repeat(501), plan: "paid" });

    expect(result).toMatchObject({ ok: false, refusal: { reason: "identity_too_long", key: "userId" } });
    expect(attributeInserts()).toEqual([]);
  });

  test("takes the unique-value locks before the contact's row lock", async () => {
    keys = [{ id: "key-email", key: "email", dataType: "string" }];

    await update({ email: "a@x.io" });

    const valueLock = statements.findIndex((sql) => sql.includes("pg_advisory_xact_lock"));
    const rowLock = statements.findIndex((sql) => sql.includes("FOR NO KEY UPDATE"));
    expect(valueLock).toBeGreaterThanOrEqual(0);
    expect(rowLock).toBeGreaterThan(valueLock);
  });

  test("an update that sets no unique value takes no value lock", async () => {
    await update(manyValues(2));

    expect(statements.some((sql) => sql.includes("pg_advisory_xact_lock"))).toBe(false);
  });
});

describe("createDirectoryContact in lenient mode", () => {
  beforeEach(() => {
    statements.length = 0;
    raw.length = 0;
    vi.clearAllMocks();
  });

  const createdColumns = async (attributes: Record<string, string>) => {
    keys = [
      { id: "key-email", key: "email", dataType: "string" },
      { id: "key-seats", key: "seats", dataType: "number" },
    ];
    const result = await createDirectoryContact({
      directory,
      workspaceId: "ws-1",
      attributes,
      mode: "lenient",
      read: () => Promise.resolve("contact"),
    });
    expect(result.ok).toBe(true);
    const [{ data }] = tx.contact.create.mock.calls[0] as unknown as [
      { data: { attributes: { createMany: { data: { attributeKeyId: string }[] } } } },
    ];
    return data.attributes.createMany.data.find(({ attributeKeyId }) => attributeKeyId === "key-seats");
  };

  test.each(["", "  "])("keeps a blank value %j on a number key as text, with no number", async (blank) => {
    await expect(createdColumns({ email: "a@x.io", seats: blank })).resolves.toEqual({
      attributeKeyId: "key-seats",
      value: blank,
      valueNumber: null,
      valueDate: null,
    });
  });

  test("still converts a numeric value on a number key", async () => {
    await expect(createdColumns({ email: "a@x.io", seats: "42.0" })).resolves.toEqual({
      attributeKeyId: "key-seats",
      value: "42",
      valueNumber: 42,
      valueDate: null,
    });
  });
});
