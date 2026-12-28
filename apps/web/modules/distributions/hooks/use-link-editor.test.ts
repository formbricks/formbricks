/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createQueryWrapper } from "@/modules/api/lib/hook-test-utils";
import { type TDistribution, distributionKeys, updateDistribution } from "../lib/api-client";
import { useLinkEditorWrites } from "./use-link-editor";

vi.mock("../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api-client")>()),
  updateDistribution: vi.fn(),
  publishDistribution: vi.fn(),
}));

const distribution = (updatedAt: string) =>
  ({ id: "d1", surveyId: "s1", name: "Newsletter", status: "draft", updatedAt }) as TDistribution;

const renderWrites = (initial: TDistribution) => {
  const { wrapper, queryClient } = createQueryWrapper();
  return { ...renderHook(() => useLinkEditorWrites(initial), { wrapper }), queryClient };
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

  test("a change made elsewhere that a refetch brings in isn't taken as read, so the save is refused", async () => {
    vi.mocked(updateDistribution).mockResolvedValue(distribution("2026-12-22T09:50:00.000Z"));
    const { result, queryClient } = renderWrites(distribution("2026-12-22T09:30:00.000Z"));

    act(() => {
      queryClient.setQueryData(distributionKeys.detail("s1", "d1"), {
        ...distribution("2026-12-22T09:45:00.000Z"),
        name: "Renamed elsewhere",
      });
    });
    await act(() => result.current.save.mutateAsync({ isVerifyEmailEnabled: true }));

    expect(vi.mocked(updateDistribution).mock.calls[0]?.[0].patch.expectedUpdatedAt).toBe(
      "2026-12-22T09:30:00.000Z"
    );
  });
});
