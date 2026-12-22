/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createQueryWrapper } from "@/modules/api/lib/hook-test-utils";
import { type TDistribution, updateDistribution } from "../lib/api-client";
import { useLinkEditorWrites } from "./use-link-editor";

vi.mock("../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api-client")>()),
  updateDistribution: vi.fn(),
  publishDistribution: vi.fn(),
}));

const distribution = (updatedAt: string) =>
  ({ id: "d1", surveyId: "s1", name: "Newsletter", status: "draft", updatedAt }) as TDistribution;

const renderWrites = (initial: TDistribution) => {
  const { wrapper } = createQueryWrapper();
  return renderHook(() => useLinkEditorWrites(initial), { wrapper });
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the editor's saves", () => {
  test("each save names the updatedAt it last read, the first from the page and later ones from the save before", async () => {
    vi.mocked(updateDistribution)
      .mockResolvedValueOnce(distribution("2026-12-22T09:31:00.000Z"))
      .mockResolvedValueOnce(distribution("2026-12-22T09:32:00.000Z"));
    const { result } = renderWrites(distribution("2026-12-22T09:30:00.000Z"));

    await act(() => result.current.save.mutateAsync({ name: "Spring" }));
    await act(() => result.current.save.mutateAsync({ name: "Summer" }));

    expect(vi.mocked(updateDistribution).mock.calls.map(([call]) => call.patch)).toEqual([
      { name: "Spring", expectedUpdatedAt: "2026-12-22T09:30:00.000Z" },
      { name: "Summer", expectedUpdatedAt: "2026-12-22T09:31:00.000Z" },
    ]);
  });
});
