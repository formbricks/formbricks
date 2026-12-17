import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { TAttributeOperator, TBaseFilters, TSegmentFilterValue } from "@formbricks/types/segment";
import { effectivelyWorkspaceVisibleWhere } from "@/lib/survey/visibility/predicate";
import { type TSegmentWithDirectory, getSegment } from "../segments";
import { segmentFilterToPrismaQuery } from "./prisma-query";

/**
 * A Prisma where clause read as nested plain data, so a test can assert on its shape. Every key reads
 * as present: a missing one fails the assertion that reads it rather than the type check.
 */
type TClauseTree = { [key: string]: TClauseTree };
const asClauseTree = (value: unknown) => value as TClauseTree;
/** A leaf of that tree that holds a Date. */
const asDate = (value: unknown) => value as Date;

const mockQueryRawUnsafe = vi.hoisted(() =>
  vi.fn<(query: string, ...values: unknown[]) => Promise<{ contactId: string }[]>>()
);
const mockFindFirst = vi.hoisted(() => vi.fn<() => Promise<{ id: string } | null>>());

vi.mock("@formbricks/database", () => ({
  prisma: {
    $queryRawUnsafe: mockQueryRawUnsafe,
    contactAttribute: {
      findFirst: mockFindFirst,
    },
  },
}));

vi.mock("../segments", () => ({
  getSegment: vi.fn(),
}));

vi.mock("react", () => ({
  cache: <T>(fn: T) => fn,
}));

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

  test("generate a basic where clause for an empty filter", async () => {
    const filters: TBaseFilters = [];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    expect(result).toEqual({
      data: {
        whereClause: {
          AND: [{ directoryId: mockDirectoryId }, {}],
        },
      },
      ok: true,
    });
  });

  test("handle complex filters with multiple attribute operators", async () => {
    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "attr_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "email",
          },
          value: "test@example.com",
          qualifier: {
            operator: "equals",
          },
        },
      },
      {
        id: "filter_2",
        connector: "and",
        resource: {
          id: "attr_2",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "name",
          },
          value: "John",
          qualifier: {
            operator: "contains",
          },
        },
      },
      {
        id: "filter_3",
        connector: "or",
        resource: {
          id: "attr_3",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "age",
          },
          value: 30,
          qualifier: {
            operator: "greaterThan",
          },
        },
      },
      {
        id: "filter_4",
        connector: "and",
        resource: {
          id: "attr_4",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "company",
          },
          value: "",
          qualifier: {
            operator: "isSet",
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    expect(result.ok).toBe(true);
    if (result.ok) {
      // AND-before-OR precedence: [email AND name] OR [age AND company].
      // The `or` connector on filter_3 opens a new AND group, so email+name form the first group and
      // age+company the second — NOT a flat (email AND name AND company) AND age.
      const emailClause = {
        attributes: {
          some: {
            attributeKey: { key: "email", directoryId: mockDirectoryId },
            value: { equals: "test@example.com", mode: "insensitive" },
          },
        },
      };
      const nameClause = {
        attributes: {
          some: {
            attributeKey: { key: "name", directoryId: mockDirectoryId },
            value: { contains: "John", mode: "insensitive" },
          },
        },
      };
      const ageClause = {
        attributes: {
          some: {
            attributeKey: { key: "age", directoryId: mockDirectoryId },
            valueNumber: { gt: 30 },
          },
        },
      };
      const companyClause = {
        attributes: {
          some: {
            attributeKey: { key: "company", directoryId: mockDirectoryId },
          },
        },
      };
      expect(result.data.whereClause.AND?.[1]).toEqual({
        OR: [{ AND: [emailClause, nameClause] }, { AND: [ageClause, companyClause] }],
      });
    }
  });

  test("should handle nested filters with different types (attribute, person, device)", async () => {
    const filters: TBaseFilters = [
      {
        id: "group_1",
        connector: null,
        resource: [
          {
            id: "nested_1",
            connector: null,
            resource: {
              id: "attr_1",
              root: {
                type: "attribute" as const,
                contactAttributeKey: "email",
              },
              value: "test@example.com",
              qualifier: {
                operator: "equals",
              },
            },
          },
          {
            id: "nested_2",
            connector: "and",
            resource: {
              id: "person_1",
              root: {
                type: "person" as const,
                personIdentifier: "userId",
              },
              value: "user123",
              qualifier: {
                operator: "equals",
              },
            },
          },
          {
            id: "nested_3",
            connector: "or",
            resource: {
              id: "device_1",
              root: {
                type: "device" as const,
                deviceType: "phone",
              },
              value: "phone",
              qualifier: {
                operator: "equals",
              },
            },
          },
        ],
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    if (result.ok) {
      const whereClause = asClauseTree(result.data.whereClause);
      const nestedConditionsAnd = whereClause.AND?.[1].AND?.[0].AND;
      expect(nestedConditionsAnd).toContainEqual({
        attributes: {
          some: {
            attributeKey: { key: "email", directoryId: mockDirectoryId },
            value: { equals: "test@example.com", mode: "insensitive" },
          },
        },
      });

      expect(nestedConditionsAnd).toContainEqual({
        attributes: {
          some: {
            attributeKey: { key: "userId", directoryId: mockDirectoryId },
            value: { equals: "user123", mode: "insensitive" },
          },
        },
      });

      // Note: Device filters are evaluated at runtime (from User-Agent), not as database queries.
      // When no deviceType is provided to segmentFilterToPrismaQuery, device filters return empty constraint.
      // The OR clause will be empty or not present since device filter returns {}.
    }
  });

  test("handle segment filters with nested segments and error cases", async () => {
    const nestedSegmentId = "segment-nested-123";
    const nestedFilters: TBaseFilters = [
      {
        id: "filter_nested_1",
        connector: null,
        resource: {
          id: "attr_nested_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "company",
          },
          value: "Formbricks",
          qualifier: {
            operator: "equals",
          },
        },
      },
    ];

    // Mock the getSegment function to return a segment with filters
    const mockSegment: TSegmentWithDirectory = {
      id: nestedSegmentId,
      filters: nestedFilters,
      workspaceId: "workspace-456",
      directoryId: mockDirectoryId,
      title: "Test Segment",
      description: null,
      isPrivate: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    };

    vi.mocked(getSegment).mockResolvedValue(mockSegment);

    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "attr_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "email",
          },
          value: "test@example.com",
          qualifier: {
            operator: "equals",
          },
        },
      },
      {
        id: "filter_2",
        connector: "and",
        resource: {
          id: "segment_1",
          root: {
            type: "segment" as const,
            segmentId: nestedSegmentId,
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
      {
        id: "filter_3",
        connector: "or",
        resource: {
          id: "segment_2",
          root: {
            type: "segment" as const,
            segmentId: "non-existent-segment",
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
    ];

    // Mock getSegment to return null for the non-existent segment
    vi.mocked(getSegment).mockResolvedValueOnce(mockSegment);
    vi.mocked(getSegment).mockResolvedValueOnce(null as unknown as TSegmentWithDirectory);

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    if (result.ok) {
      expect(result.data.whereClause.AND?.[1]).toEqual({
        AND: [
          {
            attributes: {
              some: {
                attributeKey: { key: "email", directoryId: mockDirectoryId },
                value: { equals: "test@example.com", mode: "insensitive" },
              },
            },
          },
          {
            AND: [
              {
                attributes: {
                  some: {
                    attributeKey: { key: "company", directoryId: mockDirectoryId },
                    value: { equals: "Formbricks", mode: "insensitive" },
                  },
                },
              },
            ],
          },
        ],
      });
    }

    // Verify getSegment was called with both segment IDs
    expect(getSegment).toHaveBeenCalledWith(nestedSegmentId);
    expect(getSegment).toHaveBeenCalledWith("non-existent-segment");
  });

  test("handle errors and rethrow them", async () => {
    const error = new Error("Test error");
    // Test with a segment filter that will call getSegment and throw
    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "segment_1",
          root: {
            type: "segment" as const,
            segmentId: "failing-segment-id",
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
    ];

    // Mock getSegment to throw an error
    vi.mocked(getSegment).mockRejectedValueOnce(error);

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        type: "bad_request",
        message: "Failed to convert segment filters to Prisma query",
      });
    }
  });

  test("generate a where clause for a segment filter", async () => {
    const nestedSegmentId = "segment-nested-123";
    const nestedFilters: TBaseFilters = [
      {
        id: "filter_nested_1",
        connector: null,
        resource: {
          id: "attr_nested_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "company",
          },
          value: "Formbricks",
          qualifier: {
            operator: "equals",
          },
        },
      },
    ];

    // Mock the getSegment function to return a segment with filters
    const mockSegment: TSegmentWithDirectory = {
      id: nestedSegmentId,
      filters: nestedFilters,
      workspaceId: "workspace-456",
      directoryId: mockDirectoryId,
      title: "Test Segment",
      description: null,
      isPrivate: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    };

    vi.mocked(getSegment).mockResolvedValue(mockSegment);

    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "segment_1",
          root: {
            type: "segment",
            segmentId: nestedSegmentId,
          },
          value: "", // value doesn't matter for segment filters
          qualifier: {
            operator: "userIsIn", // operator doesn't matter for segment filters
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    if (result.ok) {
      // The result should include the nested segment's filters
      expect(result.data.whereClause.AND?.[1]).toEqual({
        AND: [
          {
            AND: [
              {
                attributes: {
                  some: {
                    attributeKey: {
                      key: "company",
                      directoryId: mockDirectoryId,
                    },
                    value: { equals: "Formbricks", mode: "insensitive" },
                  },
                },
              },
            ],
          },
        ],
      });
    }

    // Verify getSegment was called with the correct ID
    expect(getSegment).toHaveBeenCalledWith(nestedSegmentId);
  });

  test("handle circular references in segment filters", async () => {
    // Mock getSegment to simulate a circular reference
    const circularSegment: TSegmentWithDirectory = {
      id: mockSegmentId, // Same ID creates the circular reference
      filters: [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "segment_1",
            root: {
              type: "segment" as const,
              segmentId: mockSegmentId, // Circular reference
            },
            value: "",
            qualifier: {
              operator: "userIsIn",
            },
          },
        },
      ],
      workspaceId: "workspace-456",
      directoryId: mockDirectoryId,
      title: "Circular Segment",
      description: null,
      isPrivate: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    };

    vi.mocked(getSegment).mockResolvedValue(circularSegment);

    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "segment_1",
          root: {
            type: "segment" as const,
            segmentId: mockSegmentId, // Circular reference
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    if (result.ok) {
      expect(result.data.whereClause.AND?.[1]).toEqual({});
    }
  });

  test("handle missing segments in segment filters", async () => {
    const nestedSegmentId = "segment-missing-123";

    vi.mocked(getSegment).mockResolvedValue(null as unknown as TSegmentWithDirectory);

    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "segment_1",
          root: {
            type: "segment" as const,
            segmentId: nestedSegmentId,
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    if (result.ok) {
      expect(result.data.whereClause.AND?.[1]).toEqual({});
    }
  });

  test("complex test: combination of all operators and nested filters", async () => {
    // Create a nested segment
    const nestedSegmentId = "segment-nested-456";
    const nestedFilters: TBaseFilters = [
      {
        id: "nested_filter_1",
        connector: null,
        resource: {
          id: "nested_attr_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "role",
          },
          value: "admin",
          qualifier: {
            operator: "equals",
          },
        },
      },
    ];

    // Mock the nested segment
    const mockNestedSegment: TSegmentWithDirectory = {
      id: nestedSegmentId,
      filters: nestedFilters,
      workspaceId: "workspace-456",
      directoryId: mockDirectoryId,
      title: "Role Segment",
      description: null,
      isPrivate: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    };

    vi.mocked(getSegment).mockResolvedValue(mockNestedSegment);

    // Complex filters combining multiple types and operators
    const filters: TBaseFilters = [
      {
        id: "group_1",
        connector: null,
        resource: [
          {
            id: "subgroup_1",
            connector: null,
            resource: [
              // Attribute with isNotSet operator
              {
                id: "filter_1",
                connector: null,
                resource: {
                  id: "attr_1",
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
              // Text comparison with endsWith
              {
                id: "filter_2",
                connector: "and",
                resource: {
                  id: "attr_2",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "email",
                  },
                  value: "example.com",
                  qualifier: {
                    operator: "endsWith",
                  },
                },
              },
              // Numeric comparison
              {
                id: "filter_3",
                connector: "and",
                resource: {
                  id: "attr_3",
                  root: {
                    type: "attribute" as const,
                    contactAttributeKey: "age",
                  },
                  value: 18,
                  qualifier: {
                    operator: "greaterEqual",
                  },
                },
              },
            ],
          },
          // Segment reference
          {
            id: "filter_4",
            connector: "and",
            resource: {
              id: "segment_1",
              root: {
                type: "segment" as const,
                segmentId: nestedSegmentId,
              },
              value: "",
              qualifier: {
                operator: "userIsIn",
              },
            },
          },
          // Device filter with notEquals
          {
            id: "filter_5",
            connector: "or",
            resource: {
              id: "device_1",
              root: {
                type: "device" as const,
                deviceType: "desktop",
              },
              value: "desktop",
              qualifier: {
                operator: "notEquals",
              },
            },
          },
          // Person filter
          {
            id: "filter_6",
            connector: "or",
            resource: {
              id: "person_1",
              root: {
                type: "person" as const,
                personIdentifier: "userId",
              },
              value: "user123",
              qualifier: {
                operator: "equals",
              },
            },
          },
          // Empty string test
          {
            id: "filter_7",
            connector: "and",
            resource: {
              id: "attr_4",
              root: {
                type: "attribute" as const,
                contactAttributeKey: "note",
              },
              value: "",
              qualifier: {
                operator: "equals",
              },
            },
          },
        ],
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    expect(result.ok).toBe(true);
    if (result.ok) {
      const whereClause = asClauseTree(result.data.whereClause).AND?.[1];
      expect(whereClause).toBeDefined();

      // Connectors on group_1's children are [null, and, or, or, and], so AND-before-OR precedence
      // groups them as: (subgroup AND segment) OR (device) OR (person AND note). The device filter is
      // built without a deviceType so it drops out, leaving two OR groups:
      //   (subgroup AND segment) OR (person AND note)
      const groupClause = whereClause.AND[0];
      expect(groupClause.OR).toHaveLength(2);

      // First OR group: subgroup (isNotSet AND endsWith AND >=) AND the nested role segment.
      const firstOrGroup = groupClause.OR[0];
      const subgroup = firstOrGroup.AND[0];
      expect(subgroup.AND[0]).toStrictEqual({
        NOT: {
          attributes: {
            some: {
              attributeKey: { key: "unsubscribedAt", directoryId: mockDirectoryId },
            },
          },
        },
      });
      expect(subgroup.AND[1]).toStrictEqual({
        attributes: {
          some: {
            attributeKey: { key: "email", directoryId: mockDirectoryId },
            value: { endsWith: "example.com", mode: "insensitive" },
          },
        },
      });
      expect(subgroup.AND[2]).toStrictEqual({
        attributes: {
          some: {
            attributeKey: { key: "age", directoryId: mockDirectoryId },
            valueNumber: { gte: 18 },
          },
        },
      });

      // Segment inclusion (nested role segment) is the second member of the first OR group.
      expect(firstOrGroup.AND[1].AND[0]).toStrictEqual({
        attributes: {
          some: {
            attributeKey: { key: "role", directoryId: mockDirectoryId },
            value: { equals: "admin", mode: "insensitive" },
          },
        },
      });

      // Second OR group: person AND note (device filter was skipped — evaluated at runtime, not in SQL).
      const secondOrGroup = groupClause.OR[1];
      expect(secondOrGroup.AND[0]).toStrictEqual({
        attributes: {
          some: {
            attributeKey: { key: "userId", directoryId: mockDirectoryId },
            value: { equals: "user123", mode: "insensitive" },
          },
        },
      });
      expect(secondOrGroup.AND[1]).toStrictEqual({
        attributes: {
          some: {
            attributeKey: { key: "note", directoryId: mockDirectoryId },
            value: { equals: "", mode: "insensitive" },
          },
        },
      });
    }
  });

  test("complex test: error handling with edge cases", async () => {
    // Mock circular segment that also contains null values and malformed operators
    const circularSegmentId = "segment-circular-789";
    const circularFilters: TBaseFilters = [
      {
        id: "circular_filter_1",
        connector: null,
        resource: {
          id: "circular_segment_1",
          root: {
            type: "segment" as const,
            segmentId: circularSegmentId, // Self-reference
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
      {
        id: "circular_filter_2",
        connector: "and",
        resource: {
          id: "circular_attr_1",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "status",
          },
          value: "null", // String "null" value
          qualifier: {
            operator: "invalidOperator" as unknown as TAttributeOperator, // Invalid operator
          },
        },
      },
    ];

    // Mock a second segment that has a nested segment that doesn't exist
    const secondSegmentId = "segment-second-123";
    const secondFilters: TBaseFilters = [
      {
        id: "second_filter_1",
        connector: null,
        resource: {
          id: "second_segment_1",
          root: {
            type: "segment" as const,
            segmentId: "non-existent-segment", // Non-existent segment
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
      {
        id: "second_filter_2",
        connector: "and",
        resource: {
          id: "second_segment_2",
          root: {
            type: "attribute" as const,
            contactAttributeKey: "device",
          },
          value: "mobile",
          qualifier: {
            operator: "equals",
          },
        },
      },
    ];

    // Set up the mocks
    const mockCircularSegment: TSegmentWithDirectory = {
      id: circularSegmentId,
      filters: circularFilters,
      workspaceId: "workspace-456",
      directoryId: mockDirectoryId,
      title: "Circular Segment",
      description: null,
      isPrivate: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    };

    const mockSecondSegment: TSegmentWithDirectory = {
      id: secondSegmentId,
      filters: secondFilters,
      workspaceId: "workspace-456",
      directoryId: mockDirectoryId,
      title: "Second Segment",
      description: null,
      isPrivate: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    };

    // Set up the sequence of mock calls for different segments
    vi.mocked(getSegment)
      .mockResolvedValueOnce(mockCircularSegment) // First call for circularSegmentId
      .mockResolvedValueOnce(mockSecondSegment) // Third call for secondSegmentId
      .mockResolvedValueOnce(null as unknown as TSegmentWithDirectory); // Fourth call for non-existent-segment

    // Complex filters with mixed error conditions
    const filters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "segment_1",
          root: {
            type: "segment" as const,
            segmentId: circularSegmentId, // Will cause circular reference
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
      {
        id: "filter_2",
        connector: "and",
        resource: {
          id: "segment_2",
          root: {
            type: "segment" as const,
            segmentId: secondSegmentId, // Contains missing segment
          },
          value: "",
          qualifier: {
            operator: "userIsIn",
          },
        },
      },
      {
        id: "filter_3",
        connector: "and",
        resource: {
          id: "attr_1",
          root: {
            type: "device" as const, // Device type
            deviceType: "unknownValue", // Edge case device type
          },
          value: "unknownValue",
          qualifier: {
            operator: "equals",
          },
        },
      },
    ];

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);

    expect(result.ok).toBe(true);
    if (result.ok) {
      const whereClause = asClauseTree(result.data.whereClause);
      // The circularSegmentId should be detected as circular and return an empty object
      expect(whereClause.AND?.[1].AND[0].AND).toContainEqual({
        attributes: {
          some: {
            attributeKey: {
              key: "status",
              directoryId: mockDirectoryId,
            },
            value: "null",
          },
        },
      });

      // Note: Device filters are evaluated at runtime (from User-Agent), not as database queries.
      // When no deviceType is provided to segmentFilterToPrismaQuery, device filters return empty constraint.
    }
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

    expect(result.ok).toBe(true);
    if (result.ok) {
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
    }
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

    expect(result.ok).toBe(true);
    if (result.ok) {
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
    }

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

    expect(result.ok).toBe(true);
    if (result.ok) {
      const filterClause = asClauseTree(result.data.whereClause.AND?.[1]);
      expect(filterClause.AND[0]).toEqual({
        attributes: {
          some: {
            attributeKey: { key: "score", directoryId: mockDirectoryId },
            valueNumber: { lte: 100 },
          },
        },
      });
    }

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

      expect(result.ok).toBe(true);
      if (result.ok) {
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
      }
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

      expect(result.ok).toBe(true);
      if (result.ok) {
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
      }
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

      expect(result.ok).toBe(true);
      if (result.ok) {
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
      }
    });

    test("handle isSameDay date operator", async () => {
      const targetDate = "2024-07-04";
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "eventDate",
            },
            value: targetDate,
            qualifier: {
              operator: "isSameDay",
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

      expect(result.ok).toBe(true);
      if (result.ok) {
        const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
        const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
        // isSameDay should generate OR with valueDate and string fallback
        const dateAttr = asClauseTree(filterClause)?.AND?.[0]?.attributes;
        expect(dateAttr).toBeDefined();
        const orConditions = dateAttr?.some?.OR;
        expect(orConditions).toHaveLength(2);
        const valueDate = orConditions?.[0]?.valueDate;
        expect(valueDate).toHaveProperty("gte");
        expect(valueDate).toHaveProperty("lte");
        // Verify the date range is for the same day
        const gteDate = asDate(valueDate.gte);
        const lteDate = asDate(valueDate.lte);
        expect(gteDate.getUTCFullYear()).toBe(2024);
        expect(gteDate.getUTCMonth()).toBe(6); // July is month 6 (0-indexed)
        expect(gteDate.getUTCDate()).toBe(4);
        expect(gteDate.getUTCHours()).toBe(0);
        expect(gteDate.getUTCMinutes()).toBe(0);
        expect(lteDate.getUTCFullYear()).toBe(2024);
        expect(lteDate.getUTCMonth()).toBe(6);
        expect(lteDate.getUTCDate()).toBe(4);
        expect(lteDate.getUTCHours()).toBe(23);
        expect(lteDate.getUTCMinutes()).toBe(59);
      }
    });

    test("handle isOlderThan date operator with days unit", async () => {
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "accountCreatedAt",
            },
            value: { amount: 30, unit: "days" },
            qualifier: {
              operator: "isOlderThan",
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

      expect(result.ok).toBe(true);
      if (result.ok) {
        const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
        const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
        const dateAttr = asClauseTree(filterClause)?.AND?.[0]?.attributes;
        expect(dateAttr).toBeDefined();
        const orConditions = dateAttr?.some?.OR;
        expect(orConditions).toHaveLength(2);
        const valueDate = orConditions?.[0]?.valueDate;
        expect(valueDate).toHaveProperty("lt");
        // The threshold should be approximately 30 days ago
        const threshold = asDate(valueDate.lt);
        const now = new Date();
        const diffMs = now.getTime() - threshold.getTime();
        const diffDays = diffMs / (1000 * 60 * 60 * 24);
        // Allow some tolerance for test execution time
        expect(diffDays).toBeGreaterThanOrEqual(29.9);
        expect(diffDays).toBeLessThanOrEqual(30.1);
      }
    });

    test("handle isNewerThan date operator with weeks unit", async () => {
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "lastPurchaseDate",
            },
            value: { amount: 2, unit: "weeks" },
            qualifier: {
              operator: "isNewerThan",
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

      expect(result.ok).toBe(true);
      if (result.ok) {
        const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
        const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
        const dateAttr = asClauseTree(filterClause)?.AND?.[0]?.attributes;
        expect(dateAttr).toBeDefined();
        const orConditions = dateAttr?.some?.OR;
        expect(orConditions).toHaveLength(2);
        const valueDate = orConditions?.[0]?.valueDate;
        expect(valueDate).toHaveProperty("gte");
        // The threshold should be approximately 2 weeks (14 days) ago
        const threshold = asDate(valueDate.gte);
        const now = new Date();
        const diffMs = now.getTime() - threshold.getTime();
        const diffDays = diffMs / (1000 * 60 * 60 * 24);
        expect(diffDays).toBeGreaterThanOrEqual(13.9);
        expect(diffDays).toBeLessThanOrEqual(14.1);
      }
    });

    test("handle isOlderThan date operator with months unit", async () => {
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "subscriptionStartDate",
            },
            value: { amount: 6, unit: "months" },
            qualifier: {
              operator: "isOlderThan",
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

      expect(result.ok).toBe(true);
      if (result.ok) {
        const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
        const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
        const dateAttr = asClauseTree(filterClause)?.AND?.[0]?.attributes;
        expect(dateAttr).toBeDefined();
        const orConditions = dateAttr?.some?.OR;
        expect(orConditions).toHaveLength(2);
        const valueDate = orConditions?.[0]?.valueDate;
        expect(valueDate).toHaveProperty("lt");
        // The threshold should be approximately 6 months ago
        const threshold = asDate(valueDate.lt);
        const now = new Date();
        // Calculate expected threshold (approximately 6 months ago)
        const expectedThreshold = new Date(now);
        expectedThreshold.setMonth(expectedThreshold.getMonth() - 6);
        // Allow 2 day tolerance for month boundary differences
        const diffMs = Math.abs(threshold.getTime() - expectedThreshold.getTime());
        const diffDays = diffMs / (1000 * 60 * 60 * 24);
        expect(diffDays).toBeLessThanOrEqual(2);
      }
    });

    test("handle multiple date filters with AND connector", async () => {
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
            value: "2024-01-01",
            qualifier: {
              operator: "isAfter",
            },
          },
        },
        {
          id: "filter_2",
          connector: "and",
          resource: {
            id: "attr_2",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "lastActivityDate",
            },
            value: { amount: 7, unit: "days" },
            qualifier: {
              operator: "isNewerThan",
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

      expect(result.ok).toBe(true);
      if (result.ok) {
        const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
        const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
        const andConditions = asClauseTree(filterClause).AND;
        expect(andConditions).toHaveLength(2);

        // First filter: isAfter (with OR fallback for transition)
        const firstFilter = asClauseTree(andConditions[0]);
        expect(firstFilter.attributes.some.attributeKey.key).toBe("signupDate");
        expect(firstFilter.attributes.some.OR[0].valueDate.gt).toEqual(new Date("2024-01-01"));
        expect(firstFilter.attributes.some.OR[1].valueDate).toBeNull();
        expect(firstFilter.attributes.some.OR[1].value.gt).toBe(new Date("2024-01-01").toISOString());

        // Second filter: isNewerThan (with OR fallback for transition)
        const secondFilter = asClauseTree(andConditions[1]);
        expect(secondFilter.attributes.some.attributeKey.key).toBe("lastActivityDate");
        expect(secondFilter.attributes.some.OR[0].valueDate).toHaveProperty("gte");
      }
    });

    test("handle date filter combined with string and number filters", async () => {
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "attr_1",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "plan",
            },
            value: "premium",
            qualifier: {
              operator: "equals",
            },
          },
        },
        {
          id: "filter_2",
          connector: "and",
          resource: {
            id: "attr_2",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "purchaseCount",
            },
            value: 5,
            qualifier: {
              operator: "greaterThan",
            },
          },
        },
        {
          id: "filter_3",
          connector: "and",
          resource: {
            id: "attr_3",
            root: {
              type: "attribute" as const,
              contactAttributeKey: "lastPurchaseDate",
            },
            value: { amount: 30, unit: "days" },
            qualifier: {
              operator: "isNewerThan",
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

      expect(result.ok).toBe(true);
      if (result.ok) {
        const whereClause = result.data.whereClause as Prisma.ContactWhereInput;
        const filterClause = (whereClause.AND as Prisma.ContactWhereInput[])?.[1];
        const andConditions = asClauseTree(filterClause).AND;
        expect(andConditions).toHaveLength(3);

        // String filter uses 'value'
        expect(asClauseTree(andConditions[0]).attributes.some.value).toEqual({
          equals: "premium",
          mode: "insensitive",
        });

        // Number filter uses clean Prisma filter post-backfill
        expect(andConditions[1]).toEqual({
          attributes: {
            some: {
              attributeKey: { key: "purchaseCount", directoryId: mockDirectoryId },
              valueNumber: { gt: 5 },
            },
          },
        });

        // Date filter uses OR fallback with 'valueDate' and string 'value'
        expect(asClauseTree(andConditions[2]).attributes.some.OR[0].valueDate).toHaveProperty("gte");
      }
    });
  });

  // ENG-7981: keys are unique per directory, so every key match names the directory. Postgres can then
  // resolve the key through its (directoryId, key) index instead of every directory's key of that name.
  describe("attribute key matches are scoped to the directory", () => {
    const attributeFilter = (
      contactAttributeKey: string,
      operator: TAttributeOperator,
      value: TSegmentFilterValue
    ): TBaseFilters => [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "attr_1",
          root: { type: "attribute", contactAttributeKey },
          value,
          qualifier: { operator },
        },
      },
    ];

    const clauseFor = async (filters: TBaseFilters) => {
      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        filters,
        mockDirectoryId,
        mockWorkspaceId
      );
      if (!result.ok) throw new Error("the filter did not build");
      return asClauseTree(result.data.whereClause).AND[1].AND[0];
    };

    test.each<[string, TAttributeOperator, string | number]>([
      ["isSet", "isSet", ""],
      ["a string value", "equals", "Berlin"],
      ["a number value", "greaterThan", 5],
    ])("%s", async (_label, operator, value) => {
      const clause = await clauseFor(attributeFilter("city", operator, value));

      expect(clause.attributes.some.attributeKey).toMatchObject({
        key: "city",
        directoryId: mockDirectoryId,
      });
    });

    test("isNotSet", async () => {
      const clause = await clauseFor(attributeFilter("city", "isNotSet", ""));

      expect(clause.NOT.attributes.some.attributeKey).toEqual({ key: "city", directoryId: mockDirectoryId });
    });

    test("a date value", async () => {
      const clause = await clauseFor(attributeFilter("signupDate", "isAfter", "2026-01-01"));

      expect(clause.attributes.some.attributeKey).toEqual({
        key: "signupDate",
        directoryId: mockDirectoryId,
        dataType: "date",
      });
    });

    test("the userId person filter", async () => {
      const filters: TBaseFilters = [
        {
          id: "filter_1",
          connector: null,
          resource: {
            id: "person_1",
            root: { type: "person", personIdentifier: "userId" },
            value: "user-1",
            qualifier: { operator: "equals" },
          },
        },
      ];

      const clause = await clauseFor(filters);

      expect(clause.attributes.some.attributeKey).toEqual({ key: "userId", directoryId: mockDirectoryId });
    });
  });
});

describe("survey interaction filters", () => {
  const mockSegmentId = "segment-si";
  const mockDirectoryId = "directory-si";
  const mockWorkspaceId = "workspace-si";
  // Fixed clock so the window cutoff is deterministic.
  const now = new Date("2026-07-20T00:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  const buildFilter = (operator: string, value: unknown): TBaseFilters => [
    {
      id: "filter_si",
      connector: null,
      resource: {
        id: "si_1",
        root: { type: "surveyInteraction" as const },
        qualifier: { operator: operator as never },
        value: value as never,
      },
    },
  ];

  // Extract the single filter's where clause from the wrapped result.
  const extractClause = (result: unknown) => {
    const whereClause = asClauseTree(result).data.whereClause;
    return whereClause.AND[1].AND[0];
  };

  test("haveSeen with any scope maps to displays within the window", async () => {
    const filters = buildFilter("haveSeen", {
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 1, unit: "months" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.displays.some.createdAt.gte).toEqual(new Date("2026-06-20T00:00:00.000Z"));
    expect(clause.displays.some.surveyId).toBeUndefined();
    // ENG-6870: "any" means any workspace-visible survey — a restricted one's interactions never count.
    expect(clause.displays.some.survey).toEqual({
      visibility: "workspace",
      OR: [{ visibilityPending: false }, { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } }],
    });
  });

  test("any scope is limited to workspace-visible surveys on responses too, negated or not", async () => {
    const filters = buildFilter("haveNotCompleted", {
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 7, unit: "days" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.NOT.responses.some.survey).toBe(effectivelyWorkspaceVisibleWhere);
  });

  test("haveSeen with specific scope constrains surveyId", async () => {
    const filters = buildFilter("haveSeen", {
      surveyScope: "specific",
      surveyIds: ["survey_a", "survey_b"],
      within: { amount: 2, unit: "weeks" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.displays.some.surveyId).toEqual({ in: ["survey_a", "survey_b"] });
    expect(clause.displays.some.survey).toBeUndefined();
    // 2 weeks = 14 days before the fixed clock
    expect(clause.displays.some.createdAt.gte).toEqual(new Date("2026-07-06T00:00:00.000Z"));
  });

  test("haveNotSeen wraps the displays clause in NOT", async () => {
    const filters = buildFilter("haveNotSeen", {
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 1, unit: "days" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.NOT.displays.some.createdAt.gte).toEqual(new Date("2026-07-19T00:00:00.000Z"));
  });

  test("haveStartedRespondingTo maps to responses without finished flag", async () => {
    const filters = buildFilter("haveStartedRespondingTo", {
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 1, unit: "months" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.responses.some.finished).toBeUndefined();
    expect(clause.responses.some.createdAt.gte).toEqual(new Date("2026-06-20T00:00:00.000Z"));
  });

  test("haveCompleted maps to responses with finished=true", async () => {
    const filters = buildFilter("haveCompleted", {
      surveyScope: "specific",
      surveyIds: ["survey_a"],
      within: { amount: 1, unit: "months" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.responses.some.finished).toBe(true);
    expect(clause.responses.some.surveyId).toEqual({ in: ["survey_a"] });
  });

  test("haveNotCompleted wraps the completed clause in NOT", async () => {
    const filters = buildFilter("haveNotCompleted", {
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 1, unit: "months" },
    });

    const result = await segmentFilterToPrismaQuery(mockSegmentId, filters, mockDirectoryId, mockWorkspaceId);
    const clause = extractClause(result);

    expect(clause.NOT.responses.some.finished).toBe(true);
  });
  describe("nested segments of another directory", () => {
    // Regression: getSegment looks up by id alone and segmentId comes from a caller-authored filter
    // tree, so another directory's segment could be nested and its filters evaluated against contacts
    // the caller controls — probing seeded values against membership reveals the other team's rules.
    // Decision 24: segments belong to the directory, so a segment of another workspace on the same
    // directory is the caller's own.
    const nestedFilters: TBaseFilters = [
      {
        id: "nested_filter_1",
        connector: null,
        resource: {
          id: "attr_secret",
          root: { type: "attribute" as const, contactAttributeKey: "plan" },
          value: "enterprise",
          qualifier: { operator: "equals" },
        },
      },
    ];

    const buildNestedSegment = (
      directoryId: string | null,
      workspaceId: string | null
    ): TSegmentWithDirectory => ({
      id: "nested-segment-id",
      filters: nestedFilters,
      workspaceId,
      directoryId,
      title: "Another team's segment",
      description: null,
      isPrivate: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      surveys: [],
      activeSurveys: [],
      inactiveSurveys: [],
    });

    const nestingFilters: TBaseFilters = [
      {
        id: "filter_1",
        connector: null,
        resource: {
          id: "segment_1",
          root: { type: "segment" as const, segmentId: "nested-segment-id" },
          value: "",
          qualifier: { operator: "userIsIn" },
        },
      },
    ];

    test("does not apply the filters of a segment from another directory", async () => {
      vi.mocked(getSegment).mockResolvedValue(buildNestedSegment("someone-elses-directory", "workspace-456"));

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        nestingFilters,
        mockDirectoryId,
        mockWorkspaceId
      );

      expect(result.ok).toBe(true);
      // The foreign segment resolves to {}, so nothing from its filter tree leaks into the query.
      expect(JSON.stringify(result)).not.toContain("enterprise");
    });

    test("does not apply the filters of a segment with no directory", async () => {
      vi.mocked(getSegment).mockResolvedValue(buildNestedSegment(null, "workspace-456"));

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        nestingFilters,
        mockDirectoryId,
        mockWorkspaceId
      );

      expect(JSON.stringify(result)).not.toContain("enterprise");
    });

    test("applies the filters of a segment another workspace of the directory made", async () => {
      vi.mocked(getSegment).mockResolvedValue(buildNestedSegment(mockDirectoryId, "another-workspace"));

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        nestingFilters,
        mockDirectoryId,
        mockWorkspaceId
      );

      expect(result.ok).toBe(true);
      expect(JSON.stringify(result)).toContain("enterprise");
    });

    test("does not apply the filters of another workspace's private segment on the directory", async () => {
      vi.mocked(getSegment).mockResolvedValue({
        ...buildNestedSegment(mockDirectoryId, "another-workspace"),
        isPrivate: true,
      });

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        nestingFilters,
        mockDirectoryId,
        mockWorkspaceId
      );

      expect(result.ok).toBe(true);
      expect(JSON.stringify(result)).not.toContain("enterprise");
    });

    test("applies the filters of the workspace's own private segment", async () => {
      vi.mocked(getSegment).mockResolvedValue({
        ...buildNestedSegment(mockDirectoryId, mockWorkspaceId),
        isPrivate: true,
      });

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        nestingFilters,
        mockDirectoryId,
        mockWorkspaceId
      );

      expect(JSON.stringify(result)).toContain("enterprise");
    });

    test("applies the filters of a segment whose origin workspace was deleted", async () => {
      vi.mocked(getSegment).mockResolvedValue(buildNestedSegment(mockDirectoryId, null));

      const result = await segmentFilterToPrismaQuery(
        mockSegmentId,
        nestingFilters,
        mockDirectoryId,
        mockWorkspaceId
      );

      expect(JSON.stringify(result)).toContain("enterprise");
    });
  });
});
