import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import { lockDirectoryAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import { findV3SegmentFilterReferenceIssues, lockV3SegmentFilterReferences } from "./filter-references";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    contactAttributeKey: { findMany: vi.fn() },
    segment: { findMany: vi.fn() },
  },
}));

// The FOR KEY SHARE lock itself is proven by `segment-operations.*.integration.test.ts`; here it is the seam.
vi.mock("@/modules/ee/contacts/segments/lib/attribute-key-use", () => ({
  lockDirectoryAttributeKeys: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/segments/lib/helper", () => ({
  PRIVATE_SEGMENT_NESTED_MESSAGE: "A segment filter can't use a survey's own targeting segment",
}));

const directoryId = "cldir000000000000000000001";
const tx = { marker: "tx" } as never;

const node = (id: string, resource: unknown) => ({ id, connector: null, resource });

const attributeFilter = (id: string, key: string) =>
  node(id, {
    id: `${id}-r`,
    root: { type: "attribute", contactAttributeKey: key },
    value: "x",
    qualifier: { operator: "equals" },
  });

const personFilter = (id: string, personIdentifier: string) =>
  node(id, {
    id: `${id}-r`,
    root: { type: "person", personIdentifier },
    value: "x",
    qualifier: { operator: "equals" },
  });

const segmentFilter = (id: string, segmentId: string) =>
  node(id, {
    id: `${id}-r`,
    root: { type: "segment", segmentId },
    value: segmentId,
    qualifier: { operator: "userIsIn" },
  });

const deviceFilter = (id: string, deviceType: string) =>
  node(id, {
    id: `${id}-r`,
    root: { type: "device", deviceType },
    value: deviceType,
    qualifier: { operator: "equals" },
  });

const filters = (...nodes: unknown[]) => nodes as unknown as TBaseFilters;

describe("findV3SegmentFilterReferenceIssues", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("returns no issues and runs no query when the filters add nothing", async () => {
    const stored = filters(attributeFilter("a", "plan"), segmentFilter("b", "clseg00000000000000000001"));

    await expect(findV3SegmentFilterReferenceIssues(stored, stored, directoryId)).resolves.toEqual([]);
    await expect(findV3SegmentFilterReferenceIssues(filters(), filters(), directoryId)).resolves.toEqual([]);

    expect(prisma.contactAttributeKey.findMany).not.toHaveBeenCalled();
    expect(prisma.segment.findMany).not.toHaveBeenCalled();
  });

  test("checks only what the write adds, one query per kind, each value once", async () => {
    // The `findMany` mocks return `select` projections. `{ partial: true }` can't type those, because array elements must still be full rows, so they are cast.
    vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([
      { key: "plan" },
      { key: "userId" },
    ] as never);
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      { id: "clsegshared0000000000001", isPrivate: false },
    ] as never);

    const stored = filters(attributeFilter("old", "legacyDeletedKey"));
    const next = filters(
      attributeFilter("old", "legacyDeletedKey"),
      attributeFilter("a", "plan"),
      node("group", [attributeFilter("a2", "plan"), personFilter("p", "userId")]),
      segmentFilter("s", "clsegshared0000000000001")
    );

    await expect(findV3SegmentFilterReferenceIssues(next, stored, directoryId)).resolves.toEqual([]);

    // Scoped to the directory; the stored (legacy) key is not re-checked; `plan` is asked for once.
    expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledWith({
      where: { directoryId, key: { in: ["plan", "userId"] } },
      select: { key: true },
    });
    expect(prisma.segment.findMany).toHaveBeenCalledWith({
      where: { directoryId, id: { in: ["clsegshared0000000000001"] } },
      select: { id: true, isPrivate: true },
    });
  });

  test("skips the segment query when no segment is added, and the key query when no key is", async () => {
    vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([{ key: "plan" }] as never);

    await findV3SegmentFilterReferenceIssues(filters(attributeFilter("a", "plan")), filters(), directoryId);
    expect(prisma.segment.findMany).not.toHaveBeenCalled();

    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      { id: "clsegshared0000000000001", isPrivate: false },
    ] as never);
    vi.mocked(prisma.contactAttributeKey.findMany).mockClear();
    await findV3SegmentFilterReferenceIssues(
      filters(segmentFilter("s", "clsegshared0000000000001")),
      filters(),
      directoryId
    );
    expect(prisma.contactAttributeKey.findMany).not.toHaveBeenCalled();
  });

  test("names every bad reference on its filter's path, in one answer", async () => {
    vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([{ key: "plan" }] as never);
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      { id: "clsegprivate000000000001", isPrivate: true },
      { id: "clsegshared0000000000001", isPrivate: false },
    ] as never);

    const issues = await findV3SegmentFilterReferenceIssues(
      filters(
        attributeFilter("a", "plan"),
        attributeFilter("b", "missingKey"),
        personFilter("c", "email"),
        deviceFilter("d", "tablet"),
        segmentFilter("e", "clsegmissing000000000001"),
        segmentFilter("f", "clsegprivate000000000001"),
        segmentFilter("g", "clsegshared0000000000001")
      ),
      filters(),
      directoryId
    );

    expect(issues).toEqual([
      {
        name: "filters.2.resource.root.personIdentifier",
        reason: "Unsupported person identifier 'email'; only 'userId' is supported",
        code: "invalid_reference",
        identifier: "email",
      },
      {
        name: "filters.3.resource.value",
        reason: "Unsupported device 'tablet'; expected one of: phone, desktop",
        code: "invalid_reference",
        identifier: "tablet",
      },
      {
        name: "filters.3.resource.root.deviceType",
        reason: "Unsupported device 'tablet'; expected one of: phone, desktop",
        code: "invalid_reference",
        identifier: "tablet",
      },
      {
        name: "filters.1.resource.root.contactAttributeKey",
        reason: "Contact attribute key 'missingKey' was not found in this contact directory",
        code: "invalid_reference",
        identifier: "missingKey",
      },
      {
        name: "filters.4.resource.root.segmentId",
        reason: "Segment 'clsegmissing000000000001' was not found in this contact directory",
        code: "invalid_reference",
        identifier: "clsegmissing000000000001",
      },
      {
        name: "filters.5.resource.root.segmentId",
        reason: "A segment filter can't use a survey's own targeting segment",
        code: "invalid_reference",
        identifier: "clsegprivate000000000001",
      },
    ]);
  });

  test("keeps a private segment nested before the rule existed saveable (only added references count)", async () => {
    const stored = filters(segmentFilter("f", "clsegprivate000000000001"));

    await expect(
      findV3SegmentFilterReferenceIssues(
        filters(segmentFilter("f", "clsegprivate000000000001")),
        stored,
        directoryId
      )
    ).resolves.toEqual([]);
    expect(prisma.segment.findMany).not.toHaveBeenCalled();
  });
});

describe("lockV3SegmentFilterReferences", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("takes no lock when the filters add no attribute key or nested segment", async () => {
    const stored = filters(attributeFilter("a", "plan"), segmentFilter("s", "clsegshared0000000000001"));

    await expect(
      lockV3SegmentFilterReferences(
        tx,
        filters(attributeFilter("a", "plan"), segmentFilter("s", "clsegshared0000000000001")),
        stored,
        directoryId
      )
    ).resolves.toEqual([]);
    expect(lockDirectoryAttributeKeys).not.toHaveBeenCalled();
  });

  test("locks the added keys in the transaction and names the ones deleted since the check", async () => {
    vi.mocked(lockDirectoryAttributeKeys).mockResolvedValue(new Set(["plan"]));

    const issues = await lockV3SegmentFilterReferences(
      tx,
      filters(attributeFilter("old", "legacy"), attributeFilter("a", "plan"), personFilter("p", "userId")),
      filters(attributeFilter("old", "legacy")),
      directoryId
    );

    expect(lockDirectoryAttributeKeys).toHaveBeenCalledWith(tx, directoryId, ["plan", "userId"]);
    expect(issues).toEqual([
      {
        name: "filters.2.resource.root.personIdentifier",
        reason: "Contact attribute key 'userId' was not found in this contact directory",
        code: "invalid_reference",
        identifier: "userId",
      },
    ]);
  });
});

describe("lockV3SegmentFilterReferences: nested segments", () => {
  const queryRaw = vi.fn();
  const lockingTx = { $queryRaw: queryRaw } as never;

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("locks only the added nested segments, after the keys, and names the ones gone since the check", async () => {
    vi.mocked(lockDirectoryAttributeKeys).mockResolvedValue(new Set(["plan"]));
    queryRaw.mockResolvedValue([{ id: "clsegshared0000000000002" }]);

    const issues = await lockV3SegmentFilterReferences(
      lockingTx,
      filters(
        segmentFilter("kept", "clsegshared0000000000001"),
        attributeFilter("a", "plan"),
        segmentFilter("s2", "clsegshared0000000000002"),
        segmentFilter("s3", "clsegshared0000000000003")
      ),
      filters(segmentFilter("kept", "clsegshared0000000000001")),
      directoryId
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [sql, ...values] = queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(sql.join("?")).toMatch(/"isPrivate" = false\s+ORDER BY "id"\s+FOR KEY SHARE/);
    expect(values).toEqual([["clsegshared0000000000002", "clsegshared0000000000003"], directoryId]);
    expect(vi.mocked(lockDirectoryAttributeKeys).mock.invocationCallOrder[0]).toBeLessThan(
      queryRaw.mock.invocationCallOrder[0]
    );
    expect(issues).toEqual([
      {
        name: "filters.3.resource.root.segmentId",
        reason: "Segment 'clsegshared0000000000003' was not found in this contact directory",
        code: "invalid_reference",
        identifier: "clsegshared0000000000003",
      },
    ]);
  });

  test("takes no segment lock when the filters nest no new segment", async () => {
    await expect(
      lockV3SegmentFilterReferences(
        lockingTx,
        filters(segmentFilter("kept", "clsegshared0000000000001")),
        filters(segmentFilter("kept", "clsegshared0000000000001")),
        directoryId
      )
    ).resolves.toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
