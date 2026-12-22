import { asClauseTree, mockFindFirst, mockQueryRawUnsafe } from "./__mocks__/prisma-query-setup";
import { afterEach, assert, beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { TAttributeOperator, TBaseFilters, TSegmentFilterValue } from "@formbricks/types/segment";
import { segmentFilterToPrismaQuery } from "./prisma-query";

/** A leaf of that tree that holds a Date. */
const asDate = (value: unknown) => value as Date;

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

  // ==========================================
  // DATE FILTER TESTS
  // ==========================================

  describe("date attribute filters", () => {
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

      assert.isTrue(result.ok);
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

      assert.isTrue(result.ok);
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

      assert.isTrue(result.ok);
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

      assert.isTrue(result.ok);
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

      assert.isTrue(result.ok);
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

      assert.isTrue(result.ok);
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
