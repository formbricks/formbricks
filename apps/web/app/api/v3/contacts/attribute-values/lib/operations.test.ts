import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { requireV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { buildAttributeValuesQuery, listV3ContactAttributeValues } from "./operations";
import { ZV3ContactAttributeValuesQuery } from "./schemas";

vi.mock("@formbricks/database", () => ({
  prisma: {
    contactAttributeKey: { findFirst: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

// The gate is a SpiceDB decision, proven by `contact-directories/lib/contents.integration.test.ts`.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContents: vi.fn(),
}));

const contactDirectoryId = "clcd0000000000000000000001";
const attributeKeyId = "clak0000000000000000000001";

const call = (query: Record<string, string>) =>
  listV3ContactAttributeValues({
    contactDirectoryId,
    query: ZV3ContactAttributeValuesQuery.parse(query),
    authentication: null,
    requestId: "req_1",
    instance: "/api/v3/contacts/attribute-values",
  });

describe("buildAttributeValuesQuery", () => {
  test("is a DISTINCT, ordered query bounded by LIMIT at the database", () => {
    const sql = buildAttributeValuesQuery({ attributeKeyId, limit: 25 });
    // Placeholder style differs between the real and the mocked Prisma (`$1` vs `?`); normalise it.
    const text = sql.sql.replaceAll(/\s+/g, " ").replaceAll(/\$\d+/g, "?");

    expect(text).toContain('SELECT DISTINCT "value" FROM "ContactAttribute"');
    expect(text).toContain('WHERE "attributeKeyId" = ?');
    expect(text).toContain(`AND "value" <> ''`);
    expect(text).toContain('ORDER BY "value" ASC LIMIT ?');
    expect(sql.values).toEqual([attributeKeyId, 25]);
  });

  test("adds an escaped case-insensitive contains when searching", () => {
    const sql = buildAttributeValuesQuery({ attributeKeyId, search: "50%_off", limit: 10 });

    expect(sql.sql.replaceAll(/\s+/g, " ").replaceAll(/\$\d+/g, "?")).toContain('AND "value" ILIKE ?');
    expect(sql.values).toEqual([attributeKeyId, String.raw`%50\%\_off%`, 10]);
  });
});

describe("ZV3ContactAttributeValuesQuery", () => {
  test("defaults the limit to 50 and caps it at 100", () => {
    expect(ZV3ContactAttributeValuesQuery.parse({ key: "plan" }).limit).toBe(50);
    expect(ZV3ContactAttributeValuesQuery.safeParse({ key: "plan", limit: "101" }).success).toBe(false);
  });

  test("rejects unknown parameters, the old workspaceId scope and a missing key", () => {
    expect(ZV3ContactAttributeValuesQuery.safeParse({ key: "plan", foo: "1" }).success).toBe(false);
    expect(
      ZV3ContactAttributeValuesQuery.safeParse({ key: "plan", workspaceId: "clws0000000000000000000001" })
        .success
    ).toBe(false);
    expect(ZV3ContactAttributeValuesQuery.safeParse({}).success).toBe(false);
  });
});

describe("listV3ContactAttributeValues", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3ContactDirectoryContents).mockResolvedValue({
      contactDirectoryId,
      organizationId: "clorg000000000000000000001",
      matchingKey: "email",
      workspaceIds: ["clws0000000000000000000001"],
    });
  });

  test("resolves the key inside the directory and returns the bounded values", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue({ id: attributeKeyId } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ value: "Enterprise" }, { value: "Pro" }] as never);

    const response = await call({ key: "plan", limit: "2" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ value: "Enterprise" }, { value: "Pro" }],
      meta: { limit: 2, truncated: false },
    });
    expect(prisma.contactAttributeKey.findFirst).toHaveBeenCalledWith({
      where: { key: "plan", directoryId: contactDirectoryId },
      select: { id: true },
    });
    const [sql] = vi.mocked(prisma.$queryRaw).mock.calls[0] as unknown as [{ values: unknown[] }];
    expect(sql.values).toEqual([attributeKeyId, 3]);
  });

  test("one value past the limit is dropped and marks the list truncated", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue({ id: attributeKeyId } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ value: "A" }, { value: "B" }, { value: "C" }] as never);

    const body = await (await call({ key: "plan", limit: "2", "filter[value][contains]": "x" })).json();

    expect(body).toEqual({ data: [{ value: "A" }, { value: "B" }], meta: { limit: 2, truncated: true } });
  });

  test("an unknown key is a 400 naming key", async () => {
    vi.mocked(prisma.contactAttributeKey.findFirst).mockResolvedValue(null);

    const response = await call({ key: "nope" });

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "key", reason: 'Unknown attribute key "nope".' },
    ]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test("returns the gate's response untouched when access is denied, and reads nothing", async () => {
    const denied = new Response(null, { status: 403 });
    vi.mocked(requireV3ContactDirectoryContents).mockResolvedValue(denied);

    expect(await call({ key: "plan" })).toBe(denied);
    expect(requireV3ContactDirectoryContents).toHaveBeenCalledWith(
      null,
      contactDirectoryId,
      "read",
      "req_1",
      "/api/v3/contacts/attribute-values"
    );
    expect(prisma.contactAttributeKey.findFirst).not.toHaveBeenCalled();
  });
});
