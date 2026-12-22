import { asClauseTree, mockFindFirst, mockQueryRawUnsafe } from "./__mocks__/prisma-query-setup";
import { afterEach, assert, beforeEach, describe, expect, test, vi } from "vitest";
import { TBaseFilters } from "@formbricks/types/segment";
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

    assert.isTrue(result.ok);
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

    assert.isTrue(result.ok);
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

    assert.isTrue(result.ok);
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

    assert.isFalse(result.ok);
    expect(result.error).toMatchObject({
      type: "bad_request",
      message: "Failed to convert segment filters to Prisma query",
    });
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

    assert.isTrue(result.ok);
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

    assert.isTrue(result.ok);
    expect(result.data.whereClause.AND?.[1]).toEqual({});
  });
});
