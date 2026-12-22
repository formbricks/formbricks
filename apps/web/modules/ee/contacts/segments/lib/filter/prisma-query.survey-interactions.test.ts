import { asClauseTree } from "./__mocks__/prisma-query-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TBaseFilters } from "@formbricks/types/segment";
import { effectivelyWorkspaceVisibleWhere } from "@/lib/survey/visibility/predicate";
import { type TSegmentWithDirectory, getSegment } from "../segments";
import { segmentFilterToPrismaQuery } from "./prisma-query";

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
