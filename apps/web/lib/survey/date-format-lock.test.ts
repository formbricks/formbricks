import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { hasResponsesLockingDateFormats, patchSendsBlocks } from "./date-format-lock";

vi.mock("@formbricks/database", () => ({
  prisma: { response: { findFirst: vi.fn() } },
}));

const surveyWith = (...types: string[]) => ({
  id: "survey-1",
  blocks: [{ elements: types.map((type) => ({ type })) }],
});

describe("hasResponsesLockingDateFormats", () => {
  beforeEach(() => {
    vi.mocked(prisma.response.findFirst).mockReset();
  });

  test("skips the read for a survey without a date question", async () => {
    expect(await hasResponsesLockingDateFormats(surveyWith("openText"))).toBe(false);
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });

  test("is true when a survey with a date question has a response", async () => {
    vi.mocked(prisma.response.findFirst).mockResolvedValue({ id: "r1" } as never);
    expect(await hasResponsesLockingDateFormats(surveyWith("openText", "date"))).toBe(true);
    expect(prisma.response.findFirst).toHaveBeenCalledWith({
      where: { surveyId: "survey-1" },
      select: { id: true },
    });
  });

  test("is false when it has none", async () => {
    vi.mocked(prisma.response.findFirst).mockResolvedValue(null);
    expect(await hasResponsesLockingDateFormats(surveyWith("date"))).toBe(false);
  });

  test("reads through the caller's transaction client", async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: "r1" });
    const tx = { response: { findFirst } } as never;
    expect(await hasResponsesLockingDateFormats(surveyWith("date"), tx)).toBe(true);
    expect(findFirst).toHaveBeenCalled();
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });
});

describe("patchSendsBlocks", () => {
  test("is true only for a body with blocks", () => {
    expect(patchSendsBlocks({ blocks: [] })).toBe(true);
    expect(patchSendsBlocks({ name: "Renamed" })).toBe(false);
    expect(patchSendsBlocks(null)).toBe(false);
  });
});
