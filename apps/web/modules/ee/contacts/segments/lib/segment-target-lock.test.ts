import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { lockWorkspaceDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import { lockSavedSegmentTarget } from "./segment-target-lock";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({ lockWorkspaceDirectory: vi.fn() }));
vi.mock("@/modules/ee/contacts/segments/lib/access", () => ({ assertActorCanTargetWithSegment: vi.fn() }));

// What the attach holds and waits on against a real database is proven by
// `integration/survey-save-segment-link.integration.test.ts` (ENG-7798); here, the decisions.
const actor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" } as const;
const target = { workspaceId: "ws_1", segmentId: "seg_root", directoryId: "dir_1", actor };

const nests = (segmentId: string) => ({
  id: `filter_${segmentId}`,
  connector: null,
  resource: {
    id: `resource_${segmentId}`,
    root: { type: "segment", segmentId },
    qualifier: { operator: "userIsIn" },
    value: segmentId,
  },
});

describe("lockSavedSegmentTarget (ENG-7798)", () => {
  beforeEach(() => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    vi.mocked(assertActorCanTargetWithSegment).mockResolvedValue(undefined);
  });

  test("refuses as not found when the workspace moved to another directory since the checks", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_2", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn() };

    await expect(lockSavedSegmentTarget(tx as never, target)).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(assertActorCanTargetWithSegment).not.toHaveBeenCalled();
  });

  test("refuses as not found when the segment was deleted or made private since the checks", async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]) };

    await expect(lockSavedSegmentTarget(tx as never, target)).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(assertActorCanTargetWithSegment).not.toHaveBeenCalled();
  });

  test("locks each nested segment once, parent level before child level, then re-checks the root as locked", async () => {
    const rootFilters = [nests("seg_a"), nests("seg_b")];
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: "seg_root", filters: rootFilters }])
        // seg_a nests the root back: a cycle, which ends here.
        .mockResolvedValueOnce([
          { id: "seg_a", filters: [nests("seg_root"), nests("seg_c")] },
          { id: "seg_b", filters: [] },
        ])
        .mockResolvedValueOnce([{ id: "seg_c", filters: [nests("seg_a")] }]),
    };

    await lockSavedSegmentTarget(tx as never, target);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    // The ids each level locks: Prisma's tagged template passes them as the first value.
    expect(tx.$queryRaw.mock.calls[1][1]).toEqual(["seg_a", "seg_b"]);
    expect(tx.$queryRaw.mock.calls[2][1]).toEqual(["seg_c"]);
    expect(assertActorCanTargetWithSegment).toHaveBeenCalledWith(
      actor,
      { id: "seg_root", isPrivate: false, filters: rootFilters, surveys: [] },
      "ws_1",
      tx
    );
  });

  test("passes on the re-check's refusal when the locked filters read a survey the caller can't see", async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ id: "seg_root", filters: [] }]) };
    const refusal = new InvalidInputError("Segment filters reference a survey you don't have access to");
    vi.mocked(assertActorCanTargetWithSegment).mockRejectedValueOnce(refusal);

    await expect(lockSavedSegmentTarget(tx as never, target)).rejects.toBe(refusal);
  });
});
