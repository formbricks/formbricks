import { asClauseTree, mockFindFirst, mockQueryRawUnsafe } from "./__mocks__/prisma-query-setup";
import { afterEach, assert, beforeEach, describe, expect, test, vi } from "vitest";
import { TAttributeOperator, TBaseFilters } from "@formbricks/types/segment";
import { type TSegmentWithDirectory, getSegment } from "../segments";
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

    assert.isTrue(result.ok);
    expect(result.data.whereClause.AND?.[1]).toEqual({});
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

    assert.isTrue(result.ok);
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

    assert.isTrue(result.ok);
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
  });
});
