import { otherPrismaError, sharedRow, uniqueViolation, workspaceId } from "./__mocks__/library-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { EMBEDDED_DATA_LIBRARY_MAX_FIELDS } from "../limits";
import {
  EmbeddedDataKeyConflictError,
  EmbeddedDataLibraryFullError,
  type TCreateSharedEmbeddedDataInput,
} from "../types";
import { bulkCreateSharedEmbeddedData } from "./library-bulk-create";

const field = (key: string, overrides: Partial<TCreateSharedEmbeddedDataInput> = {}) => ({
  key,
  name: key,
  source: "ingested" as const,
  ...overrides,
});

/** Postgres answering the insert with the rows it was given, in an order of its own. */
const echoInserts = () =>
  vi
    .mocked(prisma.embeddedData.createManyAndReturn)
    .mockImplementation(((args: { data: object[] }) =>
      Promise.resolve(
        args.data.map((row) => ({ ...sharedRow, ...row, defaultValue: null })).reverse()
      )) as never);

describe("bulkCreateSharedEmbeddedData", () => {
  test("creates every new field and answers in the request's order", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
    echoInserts();

    const result = await bulkCreateSharedEmbeddedData(workspaceId, [field("b_key"), field("a_key")]);

    expect(result).toMatchObject({
      ok: true,
      rows: [
        { status: "created", field: { key: "b_key" } },
        { status: "created", field: { key: "a_key" } },
      ],
    });
    expect(prisma.embeddedData.createManyAndReturn).toHaveBeenCalledTimes(1);
  });

  test("leaves a stored key as it is, saying whether its definition is the same", async () => {
    const other = { ...sharedRow, id: "clff9999567890123456789012", key: "region", name: "Region" };
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([sharedRow, other]);
    echoInserts();

    const result = await bulkCreateSharedEmbeddedData(workspaceId, [
      // Left-out settings mean a create's defaults, which is what `sharedRow` holds.
      field("plan_tier", { name: "Plan tier" }),
      field("region", { name: "Region", dataType: "number" }),
      field("fresh"),
    ]);

    expect(result).toMatchObject({
      ok: true,
      rows: [
        { status: "unchanged", field: { id: sharedRow.id } },
        { status: "conflict", field: { id: other.id, dataType: "string" } },
        { status: "created", field: { key: "fresh" } },
      ],
    });
    expect(vi.mocked(prisma.embeddedData.createManyAndReturn).mock.calls[0][0]?.data).toHaveLength(1);
    expect(prisma.embeddedData.update).not.toHaveBeenCalled();
  });

  test.each([
    ["name", { name: "Other" }],
    ["description", { description: "Other" }],
    ["source", { source: "computed" as const }],
    ["dataType", { dataType: "number" as const }],
    ["defaultValue", { defaultValue: "free" }],
    ["locked", { locked: true, defaultValue: null }],
  ])("a different %s under a stored key is a conflict", async (_column, change) => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([sharedRow]);

    const result = await bulkCreateSharedEmbeddedData(workspaceId, [
      field("plan_tier", { name: "Plan tier", ...change }),
    ]);

    expect(result).toMatchObject({ ok: true, rows: [{ status: "conflict" }] });
  });

  test("a call that adds nothing writes nothing, even in a full library", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([sharedRow]);
    // Past the cap, as a library filled before there was one can be.
    vi.mocked(prisma.embeddedData.count).mockResolvedValue(EMBEDDED_DATA_LIBRARY_MAX_FIELDS + 1);

    await expect(
      bulkCreateSharedEmbeddedData(workspaceId, [field("plan_tier", { name: "Plan tier" })])
    ).resolves.toMatchObject({ ok: true, rows: [{ status: "unchanged" }] });
    expect(prisma.embeddedData.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("names every invalid field and repeated key, and writes nothing", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);

    const result = await bulkCreateSharedEmbeddedData(workspaceId, [
      field("good"),
      field("Bad-Key"),
      field("amount", { dataType: "number", defaultValue: "ten" }),
      field("good"),
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map(({ index, field: name, code }) => [index, name, code])).toEqual([
      [1, "key", undefined],
      [2, "defaultValue", undefined],
      [3, "key", "duplicate_identifier"],
    ]);
    expect(prisma.embeddedData.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("fills the library to its cap and not past it", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.embeddedData.count).mockResolvedValue(EMBEDDED_DATA_LIBRARY_MAX_FIELDS);
    echoInserts();

    await expect(bulkCreateSharedEmbeddedData(workspaceId, [field("a")])).resolves.toMatchObject({
      ok: true,
    });
    // Counted after the insert; the throw rolls it back.
    vi.mocked(prisma.embeddedData.count).mockResolvedValue(EMBEDDED_DATA_LIBRARY_MAX_FIELDS + 1);
    await expect(bulkCreateSharedEmbeddedData(workspaceId, [field("a"), field("b")])).rejects.toThrow(
      EmbeddedDataLibraryFullError
    );
  });

  test("a key taken between the read and the write is a key conflict", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.embeddedData.createManyAndReturn).mockRejectedValue(uniqueViolation());

    await expect(bulkCreateSharedEmbeddedData(workspaceId, [field("a")])).rejects.toThrow(
      EmbeddedDataKeyConflictError
    );
  });

  test("any other database error passes through", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
    const failure = otherPrismaError();
    vi.mocked(prisma.embeddedData.createManyAndReturn).mockRejectedValue(failure);

    await expect(bulkCreateSharedEmbeddedData(workspaceId, [field("a")])).rejects.toBe(failure);
  });

  test("a row the database doesn't return is an error, not a silent gap", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.embeddedData.createManyAndReturn).mockResolvedValue([]);

    await expect(bulkCreateSharedEmbeddedData(workspaceId, [field("a")])).rejects.toThrow("was not returned");
  });
});
