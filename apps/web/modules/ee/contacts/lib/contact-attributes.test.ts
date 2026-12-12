import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TContactAttribute } from "@formbricks/types/contact-attribute";
import { DatabaseError } from "@formbricks/types/errors";
import {
  getContactAttributes,
  getContactAttributesWithKeyInfo,
  getDistinctAttributeValues,
  hasEmailAttribute,
  hasUserIdAttribute,
} from "./contact-attributes";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    contactAttribute: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));
vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));

const contactId = "contact-1";
const workspaceId = "env-1";
const directoryId = "directory-1";
const email = "john@example.com";
const userId = "user-123";

const mockAttributes = [
  { value: "john@example.com", attributeKey: { key: "email", name: "Email" } },
  { value: "John", attributeKey: { key: "name", name: "Name" } },
] as unknown as TContactAttribute[];

const mockAttributesWithKeyInfo = [
  {
    value: "john@example.com",
    valueNumber: null,
    valueDate: null,
    attributeKey: { key: "email", name: "Email", dataType: "string" },
  },
  {
    value: "John Doe",
    valueNumber: null,
    valueDate: null,
    attributeKey: { key: "name", name: "Name", dataType: "string" },
  },
  {
    value: "42",
    valueNumber: 42,
    valueDate: null,
    attributeKey: { key: "age", name: "Age", dataType: "number" },
  },
  {
    value: "2024-06-15T00:00:00.000Z",
    valueNumber: null,
    valueDate: new Date("2024-06-15T00:00:00.000Z"),
    attributeKey: { key: "signupDate", name: "Signup Date", dataType: "date" },
  },
];

describe("getContactAttributes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns attributes as object", async () => {
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue(mockAttributes);
    const result = await getContactAttributes(contactId);
    expect(prisma.contactAttribute.findMany).toHaveBeenCalledWith({
      where: { contactId },
      select: {
        value: true,
        valueNumber: true,
        valueDate: true,
        attributeKey: { select: { key: true, name: true, type: true, dataType: true } },
      },
    });
    expect(result).toEqual({ email: "john@example.com", name: "John" });
  });

  test("returns empty object if no attributes", async () => {
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
    const result = await getContactAttributes(contactId);
    expect(result).toEqual({});
  });

  test("throws DatabaseError on Prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test error", {
      code: "P2002",
      clientVersion: "5.0.0",
    });
    vi.mocked(prisma.contactAttribute.findMany).mockRejectedValue(prismaError);

    await expect(getContactAttributes(contactId)).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors", async () => {
    const genericError = new Error("Generic error");
    vi.mocked(prisma.contactAttribute.findMany).mockRejectedValue(genericError);

    await expect(getContactAttributes(contactId)).rejects.toThrow("Generic error");
  });
});

describe("getContactAttributesWithKeyInfo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns attributes with full metadata", async () => {
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue(
      mockAttributesWithKeyInfo as unknown as Prisma.Result<
        typeof prisma.contactAttribute,
        unknown,
        "findMany"
      >
    );

    const result = await getContactAttributesWithKeyInfo(contactId, workspaceId);

    expect(prisma.contactAttribute.findMany).toHaveBeenCalledWith({
      where: { contactId, contact: { directory: { workspaces: { some: { id: workspaceId } } } } },
      select: {
        value: true,
        valueNumber: true,
        valueDate: true,
        attributeKey: { select: { key: true, name: true, type: true, dataType: true } },
      },
    });

    expect(result).toHaveLength(4);
    expect(result[0]).toEqual({
      key: "email",
      name: "Email",
      value: "john@example.com",
      dataType: "string",
    });
    expect(result[1]).toEqual({
      key: "name",
      name: "Name",
      value: "John Doe",
      dataType: "string",
    });
    expect(result[2]).toEqual({
      key: "age",
      name: "Age",
      value: "42", // resolved from valueNumber via readAttributeValue
      dataType: "number",
    });
    expect(result[3]).toEqual({
      key: "signupDate",
      name: "Signup Date",
      value: "2024-06-15T00:00:00.000Z", // resolved from valueDate via readAttributeValue
      dataType: "date",
    });
  });

  test("returns empty array if no attributes", async () => {
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);

    const result = await getContactAttributesWithKeyInfo(contactId, workspaceId);

    expect(result).toEqual([]);
  });

  test("correctly maps all data types", async () => {
    const mixedTypeAttributes = [
      {
        value: "text value",
        valueNumber: null,
        valueDate: null,
        attributeKey: { key: "stringAttr", name: "String Attr", dataType: "string" },
      },
      {
        value: "100",
        valueNumber: 100,
        valueDate: null,
        attributeKey: { key: "numberAttr", name: "Number Attr", dataType: "number" },
      },
      {
        value: "2024-01-01T00:00:00.000Z",
        valueNumber: null,
        valueDate: new Date("2024-01-01T00:00:00.000Z"),
        attributeKey: { key: "dateAttr", name: "Date Attr", dataType: "date" },
      },
    ];

    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue(
      mixedTypeAttributes as unknown as Prisma.Result<typeof prisma.contactAttribute, unknown, "findMany">
    );

    const result = await getContactAttributesWithKeyInfo(contactId, workspaceId);

    expect(result).toHaveLength(3);
    expect(result[0].dataType).toBe("string");
    expect(result[0].value).toBe("text value");

    expect(result[1].dataType).toBe("number");
    expect(result[1].value).toBe("100"); // resolved from valueNumber

    expect(result[2].dataType).toBe("date");
    expect(result[2].value).toBe("2024-01-01T00:00:00.000Z"); // resolved from valueDate
  });

  // ENG-2290: a contact id alone is not a tenant boundary. The query must join through the contact's
  // workspace so a caller holding an authorized workspace id cannot read a foreign contact's PII.
  test("scopes the query to the contacts of the workspace's directory", async () => {
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);

    await getContactAttributesWithKeyInfo(contactId, workspaceId);

    expect(prisma.contactAttribute.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contact: { directory: { workspaces: { some: { id: workspaceId } } } },
        }),
      })
    );
  });

  test("throws DatabaseError on Prisma error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test error", {
      code: "P2002",
      clientVersion: "5.0.0",
    });
    vi.mocked(prisma.contactAttribute.findMany).mockRejectedValue(prismaError);

    await expect(getContactAttributesWithKeyInfo(contactId, workspaceId)).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors", async () => {
    const genericError = new Error("Generic error");
    vi.mocked(prisma.contactAttribute.findMany).mockRejectedValue(genericError);

    await expect(getContactAttributesWithKeyInfo(contactId, workspaceId)).rejects.toThrow("Generic error");
  });
});

describe("hasEmailAttribute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns true if email attribute exists", async () => {
    vi.mocked(prisma.contactAttribute.findFirst).mockResolvedValue({
      id: "attr-1",
    } as unknown as TContactAttribute);
    const result = await hasEmailAttribute(email, directoryId, contactId);
    expect(prisma.contactAttribute.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [{ attributeKey: { key: "email", directoryId }, value: email }, { NOT: { contactId } }],
      },
      select: { id: true },
    });
    expect(result).toBe(true);
  });

  test("returns false if email attribute does not exist", async () => {
    vi.mocked(prisma.contactAttribute.findFirst).mockResolvedValue(null);
    const result = await hasEmailAttribute(email, directoryId, contactId);
    expect(result).toBe(false);
  });
});

describe("hasUserIdAttribute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns true if userId attribute exists on another contact", async () => {
    vi.mocked(prisma.contactAttribute.findFirst).mockResolvedValue({
      id: "attr-1",
    } as unknown as TContactAttribute);
    const result = await hasUserIdAttribute(userId, directoryId, contactId);
    expect(prisma.contactAttribute.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [{ attributeKey: { key: "userId", directoryId }, value: userId }, { NOT: { contactId } }],
      },
      select: { id: true },
    });
    expect(result).toBe(true);
  });

  test("returns false if userId attribute does not exist on another contact", async () => {
    vi.mocked(prisma.contactAttribute.findFirst).mockResolvedValue(null);
    const result = await hasUserIdAttribute(userId, directoryId, contactId);
    expect(result).toBe(false);
  });
});

describe("error handling edge cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("hasEmailAttribute handles different email formats", async () => {
    vi.mocked(prisma.contactAttribute.findFirst).mockResolvedValue(null);

    // Test with various email formats
    await hasEmailAttribute("user+tag@example.com", directoryId, contactId);
    expect(prisma.contactAttribute.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([expect.objectContaining({ value: "user+tag@example.com" })]),
        }),
      })
    );
  });

  test("hasUserIdAttribute handles special characters in userId", async () => {
    vi.mocked(prisma.contactAttribute.findFirst).mockResolvedValue(null);

    await hasUserIdAttribute("user-123_abc", directoryId, contactId);
    expect(prisma.contactAttribute.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([expect.objectContaining({ value: "user-123_abc" })]),
        }),
      })
    );
  });
});

describe("getDistinctAttributeValues", () => {
  const attributeKeyId = "attribute-key-1";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ENG-7983: Prisma's `distinct` without `nativeDistinct` reads every value of the key and
  // de-duplicates in memory. The values must come from one `SELECT DISTINCT … LIMIT` in Postgres.
  test("reads the values with one SELECT DISTINCT … ORDER BY value LIMIT query, all inputs bound", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ value: "a@example.com" }, { value: "b@example.com" }]);

    const result = await getDistinctAttributeValues(attributeKeyId, directoryId, 25);

    expect(result).toEqual(["a@example.com", "b@example.com"]);
    expect(prisma.contactAttribute.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = strings.join("?").replaceAll(/\s+/g, " ");
    expect(sql).toMatch(/SELECT DISTINCT .*"value"/);
    expect(sql).toMatch(/"value" <> ''/);
    expect(sql).toMatch(/ORDER BY .*"value" LIMIT \?/);
    expect(values).toEqual(expect.arrayContaining([attributeKeyId, directoryId, 25]));
  });

  // The segment editor calls without a limit and has always been shown up to 100 values (50 × 2).
  test("keeps the segment editor at 100 values when no limit is passed", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    await getDistinctAttributeValues(attributeKeyId, directoryId);

    const [, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(values.at(-1)).toBe(100);
  });

  test("throws a DatabaseError when the query fails with a known Prisma error", async () => {
    vi.mocked(prisma.$queryRaw).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Raw query failed", { code: "P2010", clientVersion: "test" })
    );

    await expect(getDistinctAttributeValues(attributeKeyId, directoryId)).rejects.toThrow(DatabaseError);
  });
});
