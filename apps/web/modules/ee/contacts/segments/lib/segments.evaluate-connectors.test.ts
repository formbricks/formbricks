import {
  directoryId,
  mockSegmentCreateInput,
  mockSegmentPrisma,
  segmentId,
  surveyId,
} from "./__mocks__/segments-setup";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters, TEvaluateSegmentUserData, TSegmentCreateInput } from "@formbricks/types/segment";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { evaluateSegment } from "./evaluate-segment";
import { createSegment, updateSegment } from "./segments";

describe("Segment Service Tests", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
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

    test("should throw ResourceNotFoundError if referenced segment in filter is not found", async () => {
      const nonExistentSegmentId = "non-existent-segment";

      // Mock findUnique to return null, which causes getSegment to throw
      vi.mocked(prisma.segment.findUnique, { partial: true, deep: true }).mockImplementation(async (args) => {
        if (args?.where?.id === nonExistentSegmentId) {
          return null;
        }
        // Mock return for other potential calls if necessary, or keep returning null
        return null;
      });

      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "segment", segmentId: nonExistentSegmentId },
            qualifier: { operator: "userIsIn" },
            value: "",
          },
        },
      ] as TBaseFilters;

      // Assert that calling evaluateSegment rejects with the specific error
      await expect(evaluateSegment(userData, filters)).rejects.toThrow(ResourceNotFoundError);

      // Verify findUnique was called as expected
      expect(prisma.segment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: nonExistentSegmentId } })
      );
    });

    test("should evaluate 'and' connector correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "premium",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate 'and' connector correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate 'or' connector correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "premium",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate 'or' connector correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate complex 'and'/'or' combination", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "age" },
            qualifier: { operator: "greaterThan" },
            value: 25,
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate nested filters correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: [
            // Nested group - resource array doesn't need an ID itself
            {
              id: createId(),
              connector: null,
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "plan" },
                qualifier: { operator: "equals" },
                value: "premium",
              },
            },
            {
              id: createId(),
              connector: "or",
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "age" },
                qualifier: { operator: "lessThan" },
                value: 20,
              },
            },
          ],
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate nested filters correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: [
            // Nested group
            {
              id: createId(),
              connector: null,
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "plan" },
                qualifier: { operator: "equals" },
                value: "free",
              },
            },
            {
              id: createId(),
              connector: "and",
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "age" },
                qualifier: { operator: "greaterThan" },
                value: 40,
              },
            },
          ],
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should log and rethrow error during evaluation", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            // Use 'age' (a number) with 'startsWith' (a string operator) to force a TypeError in compareValues
            root: { type: "attribute", contactAttributeKey: "age" },
            qualifier: { operator: "startsWith" },
            value: "3", // The value itself doesn't matter much here
          },
        },
      ] as TBaseFilters;

      // Now, evaluateAttributeFilter will call compareValues('30', '3', 'startsWith')
      // compareValues will attempt ('30' as string).startsWith('3'), which should throw a TypeError
      // This TypeError should be caught by the try...catch in evaluateSegment
      await expect(evaluateSegment(userData, filters)).rejects.toThrow(TypeError); // Expect a TypeError specifically
      expect(logger.error).toHaveBeenCalledWith(expect.any(TypeError), "Error evaluating segment");
    });
  });

  describe("holding the attribute keys a write's filters name (ENG-7746)", () => {
    const planFilters = [
      {
        id: "f_plan",
        connector: null,
        resource: {
          id: "r_plan",
          root: { type: "attribute", contactAttributeKey: "plan" },
          qualifier: { operator: "equals" },
          value: "pro",
        },
      },
    ] as unknown as TSegmentCreateInput["filters"];
    const keysFound = (...keys: string[]) =>
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(keys.map((key) => ({ key })) as never);
    const lockedKeys = () => vi.mocked(prisma.$queryRaw).mock.calls.at(-1)?.slice(1);
    /** The segment row the write rewrites, read `FOR NO KEY UPDATE` before its keys: `stored` is what it holds now. */
    const segmentRowHolds = (stored: unknown) =>
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ filters: stored }] as never);
    const rowLock = () => vi.mocked(prisma.$queryRaw).mock.calls[0];

    beforeEach(() => {
      vi.mocked(prisma.$queryRaw).mockReset();
      vi.mocked(prisma.$transaction).mockClear();
    });

    test("a shared create holds them in its transaction before the insert", async () => {
      keysFound("plan");
      vi.mocked(prisma.segment.create).mockResolvedValue(mockSegmentPrisma);

      await createSegment(
        { ...mockSegmentCreateInput, filters: planFilters },
        { expectedDirectoryId: directoryId }
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(lockedKeys()).toEqual([directoryId, ["plan"]]);
      expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.segment.create).mock.invocationCallOrder.at(-1)!
      );
    });

    test("a shared create naming a gone key is refused, writing nothing", async () => {
      keysFound();
      vi.mocked(prisma.segment.create).mockClear();

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, filters: planFilters },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toThrow("Contact attribute key 'plan' was not found in this contact directory");
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("a survey's private save keeps a gone key its stored filters already name", async () => {
      segmentRowHolds(planFilters);
      keysFound();
      vi.mocked(prisma.segment.findUnique).mockResolvedValueOnce({
        id: segmentId,
        isPrivate: true,
        filters: planFilters,
      } as never);
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });

      await createSegment(
        {
          ...mockSegmentCreateInput,
          title: surveyId,
          isPrivate: true,
          surveyId,
          filters: planFilters,
        },
        { expectedDirectoryId: directoryId }
      );

      expect(rowLock().slice(1)).toEqual([segmentId]);
      expect(lockedKeys()).toEqual([directoryId, ["plan"]]);
      expect(prisma.segment.upsert).toHaveBeenCalled();
    });

    test("a survey's private save refuses a gone key a concurrent save dropped, read before its transaction", async () => {
      // Read before the transaction, the segment still named `plan`; its row, locked, no longer does.
      segmentRowHolds([]);
      keysFound();
      vi.mocked(prisma.segment.findUnique).mockResolvedValueOnce({
        id: segmentId,
        isPrivate: true,
        filters: planFilters,
      } as never);
      vi.mocked(prisma.segment.upsert).mockClear();

      await expect(
        createSegment(
          {
            ...mockSegmentCreateInput,
            title: surveyId,
            isPrivate: true,
            surveyId,
            filters: planFilters,
          },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toThrow("Contact attribute key 'plan' was not found in this contact directory");
      expect(prisma.segment.upsert).not.toHaveBeenCalled();
    });

    test("an update changing the filters runs in a transaction of its own and holds them", async () => {
      segmentRowHolds([]);
      keysFound("plan");
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.segment.update).mockResolvedValue(mockSegmentPrisma);

      await updateSegment(segmentId, { filters: planFilters });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(rowLock().slice(1)).toEqual([segmentId]);
      expect(lockedKeys()).toEqual([directoryId, ["plan"]]);
    });

    test("an update refuses a gone key a concurrent save dropped from the row, whatever it read first", async () => {
      // Read before the transaction, the segment named `plan`; its row, locked, no longer does.
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, filters: planFilters });
      segmentRowHolds([]);
      keysFound();
      vi.mocked(prisma.segment.update).mockClear();

      await expect(updateSegment(segmentId, { filters: planFilters })).rejects.toThrow(
        "Contact attribute key 'plan' was not found in this contact directory"
      );
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("an update in a caller's transaction holds them there, and a rename locks nothing", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      const tx = {
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ filters: [] }])
          .mockResolvedValueOnce([{ key: "plan" }]),
        // The current row is read through the transaction too, not the pool.
        segment: {
          findUnique: vi.fn().mockResolvedValue(mockSegmentPrisma),
          update: vi.fn().mockResolvedValue(mockSegmentPrisma),
        },
      };

      await updateSegment(segmentId, { filters: planFilters }, {}, tx as never);
      // The segment's row, then its keys.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(tx.segment.findUnique).toHaveBeenCalledTimes(1);
      expect(tx.segment.update).toHaveBeenCalledTimes(1);
      // Nothing in the caller's transaction reads through the pool.
      expect(prisma.segment.findUnique).not.toHaveBeenCalled();

      vi.mocked(prisma.segment.update).mockResolvedValue(mockSegmentPrisma);
      await updateSegment(segmentId, { title: "Renamed" });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });
});
