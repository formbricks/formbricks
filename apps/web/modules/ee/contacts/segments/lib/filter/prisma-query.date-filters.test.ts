import { asClauseTree, mockFindFirst, mockQueryRawUnsafe } from "./__mocks__/prisma-query-setup";
import { afterEach, assert, beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { TBaseFilters } from "@formbricks/types/segment";
import { segmentFilterToPrismaQuery } from "./prisma-query";

describe("segmentFilterToPrismaQuery", () => {
  const mockSegmentId = "segment-123";
  const mockDirectoryId = "directory-456";
  const mockWorkspaceId = "workspace-456";

  beforeEach(() => {
    vi.clearAllMocks();
    // Default: backfill is complete, no un-migrated rows
    mockFindFirst.mockResolvedValue(null);
    // Fallback path mock: raw SQL returns one matching contact when un-migrated rows exist
    mockQueryRawUnsafe.mockResolvedValue([{ contactId: "mock-contact-1" }]);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  test("complex test: advanced operators and multiple nesting levels", async () => {
    const filters: TBaseFilters = [
      {
        id: "group_1",
        connector: null,
        resource: [
          // First subgroup with various text operators
          {
            id: "subgroup_1",
            connector: null,
            resource: [
              {
                id: "nested_1",
                connector: null,
                resource: {
                  id: "attr_1",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "firstName",
                  },
                  value: "J",
                  qualifier: {
                    operator: "startsWith",
                  },
                },
              },
              {
                id: "nested_2",
                connector: "and",
                resource: {
                  id: "attr_2",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "lastName",
                  },
                  value: "son",
                  qualifier: {
                    operator: "endsWith",
                  },
                },
              },
              {
                id: "nested_3",
                connector: "and",
                resource: {
                  id: "attr_3",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "title",
                  },
                  value: "Manager",
                  qualifier: {
                    operator: "contains",
                  },
                },
              },
            ],
          },
          // Second subgroup with numeric operators
          {
            id: "subgroup_2",
            connector: "and",
            resource: [
              {
                id: "nested_4",
                connector: null,
                resource: {
                  id: "attr_4",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "loginCount",
                  },
                  value: 5,
                  qualifier: {
                    operator: "greaterThan",
                  },
                },
              },
              {
                id: "nested_5",
                connector: "and",
                resource: {
                  id: "attr_5",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "purchaseAmount",
                  },
                  value: 1000,
                  qualifier: {
                    operator: "lessEqual",
                  },
                },
              },
            ],
          },
          // Third subgroup with negation operators
          {
            id: "subgroup_3",
            connector: "or",
            resource: [
              {
                id: "nested_6",
                connector: null,
                resource: {
                  id: "attr_6",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "unsubscribedAt",
                  },
                  value: "",
                  qualifier: {
                    operator: "isNotSet",
                  },
                },
              },
              {
                id: "nested_7",
                connector: "or",
                resource: {
                  id: "attr_7",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "company",
                  },
                  value: "Competitor Inc",
                  qualifier: {
                    operator: "notEquals",
                  },
                },
              },
              {
                id: "nested_8",
                connector: "or",
                resource: {
                  id: "attr_8",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "interests",
                  },
                  value: "Spam",
                  qualifier: {
                    operator: "doesNotContain",
                  },
                },
              },
            ],
          },
        ],
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    assert.isTrue(result.ok);
    const whereClause = asClauseTree(result.data.whereClause).AND?.[1];

    // group_1's children connectors are [null, and, or], so AND-before-OR precedence yields:
    //   (subgroup_1 AND subgroup_2) OR subgroup_3
    const groupClause = whereClause.AND[0];
    expect(groupClause.OR).toHaveLength(2);

    // First OR group: subgroup_1 (text operators) AND subgroup_2 (numeric operators).
    const firstOrGroup = groupClause.OR[0];

    const firstSubgroup = firstOrGroup.AND[0];
    expect(firstSubgroup.AND).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "firstName", directoryId: mockDirectoryId },
          value: { startsWith: "J", mode: "insensitive" },
        },
      },
    });
    expect(firstSubgroup.AND).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "lastName", directoryId: mockDirectoryId },
          value: { endsWith: "son", mode: "insensitive" },
        },
      },
    });
    expect(firstSubgroup.AND).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "title", directoryId: mockDirectoryId },
          value: { contains: "Manager", mode: "insensitive" },
        },
      },
    });

    const secondSubgroup = firstOrGroup.AND[1];
    expect(secondSubgroup.AND).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "loginCount", directoryId: mockDirectoryId },
          valueNumber: { gt: 5 },
        },
      },
    });
    expect(secondSubgroup.AND).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "purchaseAmount", directoryId: mockDirectoryId },
          valueNumber: { lte: 1000 },
        },
      },
    });

    // Second OR group: subgroup_3 (all-OR negation operators).
    const thirdSubgroup = groupClause.OR[1];
    expect(thirdSubgroup.OR).toContainEqual({
      NOT: {
        attributes: {
          some: {
            attributeKey: { key: "unsubscribedAt", directoryId: mockDirectoryId },
          },
        },
      },
    });
    expect(thirdSubgroup.OR).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "company", directoryId: mockDirectoryId },
          value: { not: "Competitor Inc", mode: "insensitive" },
        },
      },
    });
    expect(thirdSubgroup.OR).toContainEqual({
      attributes: {
        some: {
          attributeKey: { key: "interests", directoryId: mockDirectoryId },
          value: { not: { contains: "Spam" }, mode: "insensitive" },
        },
      },
    });
  });

  test("number filter falls back to raw SQL when un-migrated rows exist", async () => {
    mockFindFirst.mockResolvedValue({ id: "unmigrated-row-1" });
    mockQueryRawUnsafe.mockResolvedValue([{ contactId: "mock-contact-1" }]);

    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "attr_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "age",
          },
          value: 25,
          qualifier: {
            operator: "greaterThan",
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    assert.isTrue(result.ok);
    const filterClause = asClauseTree(result.data.whereClause.AND?.[1]);
    expect(filterClause.AND[0]).toEqual({
      OR: [
        {
          attributes: {
            some: {
              attributeKey: { key: "age", directoryId: mockDirectoryId },
              valueNumber: { gt: 25 },
            },
          },
        },
        { id: { in: ["mock-contact-1"] } },
      ],
    });

    expect(mockFindFirst).toHaveBeenCalledWith({
      where: {
        attributeKey: {
          key: "age",
          directoryId: mockDirectoryId,
          dataType: "number",
        },
        valueNumber: null,
      },
      select: { id: true },
    });

    expect(mockQueryRawUnsafe).toHaveBeenCalled();
    const sqlCall = mockQueryRawUnsafe.mock.calls[0];
    expect(sqlCall[0]).toContain('cak."directoryId" = $4');
    expect(sqlCall[4]).toBe(mockDirectoryId);
  });

  test("number filter uses clean Prisma query when backfill is complete", async () => {
    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "attr_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "score",
          },
          value: 100,
          qualifier: {
            operator: "lessEqual",
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    assert.isTrue(result.ok);
    const filterClause = asClauseTree(result.data.whereClause.AND?.[1]);
    expect(filterClause.AND[0]).toEqual({
      attributes: {
        some: {
          attributeKey: { key: "score", directoryId: mockDirectoryId },
          valueNumber: { lte: 100 },
        },
      },
    });

    expect(mockFindFirst).toHaveBeenCalled();
    expect(mockQueryRawUnsafe).not.toHaveBeenCalled();
  });

  // ==========================================
  // DATE FILTER TESTS
  // ==========================================

  describe("date attribute filters", () => {
    test("handle isBefore date operator", async () => {
      const targetDate = "2024-06-15";
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "purchaseDate",
            },
            value: targetDate,
            qualifier: {
              operator: "isBefore",
            },
          },
        },
      ];

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        filters,
        mockDirectoryId,
        mockWorkspaceId
      );

      assert.isTrue(result.ok);
      const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
      const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
      expect(filterClause).toEqual({
        AND: [
          {
            attributes: {
              some: {
                attributeKey: { key: "purchaseDate", directoryId: mockDirectoryId, dataType: "date" },
                OR: [
                  { valueDate: { lt: new Date(targetDate) } },
                  { valueDate: null, value: { lt: new Date(targetDate).toISOString() } },
                ],
              },
            },
          },
        ],
      });
    });

    test("handle isAfter date operator", async () => {
      const targetDate = "2024-01-01";
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "signupDate",
            },
            value: targetDate,
            qualifier: {
              operator: "isAfter",
            },
          },
        },
      ];

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        filters,
        mockDirectoryId,
        mockWorkspaceId
      );

      assert.isTrue(result.ok);
      const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
      const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
      expect(filterClause).toEqual({
        AND: [
          {
            attributes: {
              some: {
                attributeKey: { key: "signupDate", directoryId: mockDirectoryId, dataType: "date" },
                OR: [
                  { valueDate: { gt: new Date(targetDate) } },
                  { valueDate: null, value: { gt: new Date(targetDate).toISOString() } },
                ],
              },
            },
          },
        ],
      });
    });

    test("handle isBetween date operator", async () => {
      const startDate = "2024-01-01";
      const endDate = "2024-12-31";
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "lastActivityDate",
            },
            value: [startDate, endDate],
            qualifier: {
              operator: "isBetween",
            },
          },
        },
      ];

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        filters,
        mockDirectoryId,
        mockWorkspaceId
      );

      assert.isTrue(result.ok);
      const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
      const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
      expect(filterClause).toEqual({
        AND: [
          {
            attributes: {
              some: {
                attributeKey: { key: "lastActivityDate", directoryId: mockDirectoryId, dataType: "date" },
                OR: [
                  { valueDate: { gte: new Date(startDate), lte: new Date(endDate) } },
                  {
                    valueDate: null,
                    value: {
                      gte: new Date(startDate).toISOString(),
                      lte: new Date(endDate).toISOString(),
                    },
                  },
                ],
              },
            },
          },
        ],
      });
    });
  });
});
