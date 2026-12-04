import { beforeEach, describe, expect, test, vi } from "vitest";
import { updateDirectoryContact } from "./directory-contact-writes";

vi.mock("server-only", () => ({}));

/** Every statement the update sends, in order, with the SQL of raw ones. */
const statements: string[] = [];

const sqlOf = (strings: TemplateStringsArray): string => strings.join("?").replaceAll(/\s+/g, " ").trim();

const updatedAt = new Date("2026-01-01T00:00:00.000Z");
let keys: { id: string; key: string; dataType: "string" | "number" | "date" }[] = [];

const tx = {
  $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
    statements.push(sqlOf(strings));
    return [{ updatedAt }];
  }),
  $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
    statements.push(sqlOf(strings));
    return 1;
  }),
  contact: {
    findFirst: vi.fn(async () => {
      statements.push("contact.findFirst");
      return null;
    }),
    update: vi.fn(async () => {
      statements.push("contact.update");
      return { id: "c1" };
    }),
  },
  contactAttributeKey: {
    findMany: vi.fn(async () => {
      statements.push("contactAttributeKey.findMany");
      return keys;
    }),
  },
  contactAttribute: {
    deleteMany: vi.fn(async () => {
      statements.push("contactAttribute.deleteMany");
      return { count: 0 };
    }),
    upsert: vi.fn(async () => {
      statements.push("contactAttribute.upsert");
      return {};
    }),
  },
};

vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  withWorkspaceDirectory: async (_workspaceId: string, write: (t: typeof tx) => Promise<unknown>) =>
    write(tx),
}));

const directory = { id: "dir-1", matchingKey: "email" as const };

const update = (attributes: Record<string, string | number | null>) =>
  updateDirectoryContact({
    directory,
    workspaceId: "ws-1",
    contactId: "c1",
    attributes,
    read: async () => "contact",
  });

/** `count` string keys `k0`…, each with a value. */
const manyValues = (count: number): Record<string, string> => {
  keys = Array.from({ length: count }, (_, i) => ({ id: `key-${i}`, key: `k${i}`, dataType: "string" }));
  return Object.fromEntries(keys.map(({ key }) => [key, "v"]));
};

describe("updateDirectoryContact", () => {
  beforeEach(() => {
    statements.length = 0;
    vi.clearAllMocks();
  });

  test("writes any number of values in the same number of statements", async () => {
    await update(manyValues(1));
    const forOne = statements.length;
    statements.length = 0;

    await update(manyValues(250));

    expect(statements).toHaveLength(forOne);
    expect(tx.contactAttribute.upsert).not.toHaveBeenCalled();
  });

  test("takes the unique-value locks before the contact's row lock", async () => {
    keys = [{ id: "key-email", key: "email", dataType: "string" }];

    await update({ email: "a@x.io" });

    const valueLock = statements.findIndex((sql) => sql.includes("pg_advisory_xact_lock"));
    const rowLock = statements.findIndex((sql) => sql.includes("FOR UPDATE"));
    expect(valueLock).toBeGreaterThanOrEqual(0);
    expect(rowLock).toBeGreaterThan(valueLock);
  });

  test("an update that sets no unique value takes no value lock", async () => {
    await update(manyValues(2));

    expect(statements.some((sql) => sql.includes("pg_advisory_xact_lock"))).toBe(false);
  });
});
