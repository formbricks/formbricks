import { describe, expect, test, vi } from "vitest";
import type { TSegment } from "@formbricks/types/segment";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { resolveSegmentToSave } from "./temporary-segment";

const filter = { id: "f1", connector: null, resource: { id: "r1" } };
const survey = (segment: unknown, type: TSurvey["type"] = "app") =>
  ({ id: "survey", type, workspaceId: "ws", segment }) as unknown as TSurvey;
const created = { id: "seg-new", filters: [filter] } as unknown as TSegment;

describe("resolveSegmentToSave", () => {
  test("creates a temp segment with filters as the survey's private segment, keeping its filters", async () => {
    const create = vi.fn().mockResolvedValue(created);

    await expect(resolveSegmentToSave(survey({ id: "temp", filters: [filter] }), create)).resolves.toBe(
      created
    );
    expect(create).toHaveBeenCalledWith({
      workspaceId: "ws",
      filters: [filter],
      isPrivate: true,
      surveyId: "survey",
      title: "survey",
    });
  });

  test("sends no segment for a temp segment without filters, and skips the create", async () => {
    const create = vi.fn();

    await expect(resolveSegmentToSave(survey({ id: "temp", filters: [] }), create)).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  test("sends no segment for a temp segment on a link survey", async () => {
    const create = vi.fn();

    await expect(
      resolveSegmentToSave(survey({ id: "temp", filters: [filter] }, "link"), create)
    ).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  test("sends no segment when the create is refused", async () => {
    const create = vi.fn().mockRejectedValue(new Error("refused"));

    await expect(resolveSegmentToSave(survey({ id: "temp", filters: [filter] }), create)).resolves.toBeNull();
  });

  test("passes a stored segment, or none, through unchanged", async () => {
    const create = vi.fn();
    const stored = { id: "seg-1", filters: [filter] };

    await expect(resolveSegmentToSave(survey(stored), create)).resolves.toBe(stored);
    await expect(resolveSegmentToSave(survey(null), create)).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});
