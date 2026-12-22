import {
  directoryId,
  mockSegment,
  mockSegmentPrisma,
  segmentId,
  workspaceId,
} from "./__mocks__/segments-setup";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters, TEvaluateSegmentUserData } from "@formbricks/types/segment";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { compareValues, evaluateSegment } from "./evaluate-segment";
import { getOtherWorkspaceSurveyIds, getSegmentInWorkspace } from "./segments";

describe("Segment Service Tests", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
  });

  // Decision 24: a caller acts on a segment through the workspace they work in, and every workspace of
  // the segment's directory may use it.
  describe("getSegmentInWorkspace", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    });

    test("returns a segment another workspace of the directory made", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, workspaceId: "other" });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).resolves.toEqual({
        ...mockSegment,
        workspaceId: "other",
      });
      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
    });

    test("returns a segment whose origin workspace was deleted", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, workspaceId: null });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).resolves.toMatchObject({ id: segmentId });
    });

    test("refuses a segment of another directory as not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        directoryId: "elsewhere",
      });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
    });

    test("refuses another workspace's private segment on the same directory as not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        isPrivate: true,
        workspaceId: "other",
      });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
    });

    test("returns the workspace's own private segment", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).resolves.toMatchObject({ id: segmentId });
    });

    test("refuses any segment for a workspace with no directory", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, directoryId: null });
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
    });
  });

  describe("getOtherWorkspaceSurveyIds", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    });

    test("returns the ids that are surveys of another workspace on the directory", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([{ id: "s-other" }]);

      await expect(
        getOtherWorkspaceSurveyIds(workspaceId, ["s-other", "s-unknown", "s-other"])
      ).resolves.toEqual(["s-other"]);
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["s-other", "s-unknown"] },
          workspaceId: { notIn: [workspaceId] },
          workspace: { contactDirectoryId: directoryId },
        },
        select: { id: true },
      });
    });

    test("leaves out every workspace of a scope of several (a v3 write through linked workspaces)", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([{ id: "s-other" }]);

      await expect(getOtherWorkspaceSurveyIds([workspaceId, "ws-two"], ["s-other"])).resolves.toEqual([
        "s-other",
      ]);
      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["s-other"] },
          workspaceId: { notIn: [workspaceId, "ws-two"] },
          workspace: { contactDirectoryId: directoryId },
        },
        select: { id: true },
      });
    });

    // ENG-7797: a write's re-check under its locks reads through its transaction, never the global client.
    test("reads the directory and the surveys through a transaction it is given", async () => {
      const tx = {
        workspace: { findUnique: vi.fn().mockResolvedValue({ contactDirectory: { id: directoryId } }) },
        survey: { findMany: vi.fn().mockResolvedValue([{ id: "s-other" }]) },
      };

      await expect(
        getOtherWorkspaceSurveyIds(workspaceId, ["s-other"], tx as unknown as Prisma.TransactionClient)
      ).resolves.toEqual(["s-other"]);
      expect(tx.workspace.findUnique).toHaveBeenCalledWith({
        where: { id: workspaceId },
        select: { contactDirectory: { select: { id: true } } },
      });
      expect(tx.survey.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspace: { contactDirectoryId: directoryId } }),
        })
      );
      expect(getWorkspaceContactDirectory).not.toHaveBeenCalled();
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });

    test("asks nothing for no ids or a workspace with no directory", async () => {
      await expect(getOtherWorkspaceSurveyIds(workspaceId, [])).resolves.toEqual([]);
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);
      await expect(getOtherWorkspaceSurveyIds(workspaceId, ["s-other"])).resolves.toEqual([]);
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });
  });

  describe("compareValues", () => {
    test.each([
      ["equals", "hello", "hello", true],
      ["equals", "hello", "world", false],
      ["notEquals", "hello", "world", true],
      ["notEquals", "hello", "hello", false],
      ["contains", "hello world", "world", true],
      ["contains", "hello world", "planet", false],
      ["doesNotContain", "hello world", "planet", true],
      ["doesNotContain", "hello world", "world", false],
      ["startsWith", "hello world", "hello", true],
      ["startsWith", "hello world", "world", false],
      ["endsWith", "hello world", "world", true],
      ["endsWith", "hello world", "hello", false],
      ["equals", 10, 10, true],
      ["equals", 10, 5, false],
      ["notEquals", 10, 5, true],
      ["notEquals", 10, 10, false],
      ["lessThan", 5, 10, true],
      ["lessThan", 10, 5, false],
      ["lessThan", 5, 5, false],
      ["lessEqual", 5, 10, true],
      ["lessEqual", 5, 5, true],
      ["lessEqual", 10, 5, false],
      ["greaterThan", 10, 5, true],
      ["greaterThan", 5, 10, false],
      ["greaterThan", 5, 5, false],
      ["greaterEqual", 10, 5, true],
      ["greaterEqual", 5, 5, true],
      ["greaterEqual", 5, 10, false],
      ["isSet", "hello", "", true],
      ["isSet", 0, "", true],
      ["isSet", undefined, "", false],
      ["isNotSet", "", "", true],
      ["isNotSet", null, "", true],
      ["isNotSet", undefined, "", true],
      ["isNotSet", "hello", "", false],
      ["isNotSet", 0, "", false],
    ])("should return %s for operator '%s' with values '%s' and '%s'", (operator, a, b, expected) => {
      //@ts-expect-error ignore
      expect(compareValues(a, b, operator)).toBe(expected);
    });

    test("should throw error for unknown operator", () => {
      //@ts-expect-error ignore
      expect(() => compareValues("a", "b", "unknownOperator")).toThrow(
        "Unexpected operator: unknownOperator"
      );
    });
  });

  describe("evaluateSegment", () => {
    const userId = "user-123";
    const userData = {
      userId,
      attributes: { email: "test@example.com", plan: "premium", age: 30 },
      deviceType: "desktop" as const,
    } as unknown as TEvaluateSegmentUserData;

    beforeEach(() => {
      vi.clearAllMocks();
    });

    test("should return true for empty filters", async () => {
      const result = await evaluateSegment(userData, []);
      expect(result).toBe(true);
    });

    test("should evaluate attribute 'equals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
      ] as TBaseFilters; // Cast needed for evaluateSegment input type
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate attribute 'equals' correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate attribute 'isNotSet' correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "isNotSet" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate attribute 'isSet' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "isSet" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate attribute 'greaterThan' (number) correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "age" },
            qualifier: { operator: "greaterThan" },
            value: 25,
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate person 'userId' 'equals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "person", personIdentifier: "userId" },
            qualifier: { operator: "equals" },
            value: userId,
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate person 'userId' 'equals' correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "person", personIdentifier: "userId" },
            qualifier: { operator: "equals" },
            value: "wrong-user-id",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate device 'equals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "device", deviceType: "desktop" },
            qualifier: { operator: "equals" },
            value: "desktop",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate device 'notEquals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "device" }, // deviceType is missing
            qualifier: { operator: "notEquals" },
            value: "phone",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate segment 'userIsIn' correctly (true)", async () => {
      const otherSegmentId = "other-segment-id";
      const otherSegmentFilters: TBaseFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "premium",
          },
        },
      ];
      const otherSegmentPrisma = {
        ...mockSegmentPrisma,
        id: otherSegmentId,
        filters: otherSegmentFilters,
        surveys: [],
      };

      vi.mocked(prisma.segment.findUnique, { partial: true, deep: true }).mockImplementation(async (args) => {
        if (args?.where?.id === otherSegmentId) {
          return structuredClone(otherSegmentPrisma);
        }
        return null;
      });

      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "segment", segmentId: otherSegmentId },
            qualifier: { operator: "userIsIn" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;

      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: otherSegmentId } })
      );
    });

    test("should evaluate segment 'userIsNotIn' correctly (true)", async () => {
      const otherSegmentId = "other-segment-id-2";
      const otherSegmentFilters: TBaseFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
      ];
      const otherSegmentPrisma = {
        ...mockSegmentPrisma,
        id: otherSegmentId,
        filters: otherSegmentFilters,
        surveys: [],
      };

      vi.mocked(prisma.segment.findUnique, { partial: true, deep: true }).mockImplementation(async (args) => {
        if (args?.where?.id === otherSegmentId) {
          return structuredClone(otherSegmentPrisma);
        }
        return null;
      });

      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "segment", segmentId: otherSegmentId },
            qualifier: { operator: "userIsNotIn" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;

      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: otherSegmentId } })
      );
    });
  });
});
