import { beforeEach, describe, expect, test, vi } from "vitest";
import { getDestinationPopupIssue } from "./creative-references";
import { lockCreativeRecord, updateCreativeLifecycleColumns } from "./repository";
import { restoreCreative } from "./service";

vi.mock("server-only", () => ({}));
vi.mock("./repository", () => ({
  runInCreativeTransaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({})),
  lockDestinationSurvey: vi.fn(),
  lockCreativeRecord: vi.fn(),
  updateCreativeLifecycleColumns: vi.fn(() => Promise.resolve({ id: CREATIVE_ID })),
}));
vi.mock("./creative-references", () => ({ getDestinationPopupIssue: vi.fn() }));
// A banner's state is only its Destination here: the restore rules read nothing else of it.
vi.mock("./record", () => ({
  toCreativeState: (record: { popupId: string | null }) => ({
    type: "banner",
    destination: record.popupId ? { type: "popup", popupId: record.popupId } : null,
  }),
  getLinkedSurveyId: () => null,
  getLinkedSurveyIssue: () => null,
}));

const CREATIVE_ID = "clcr1234567890123456789012";
const WORKSPACE_ID = "clws1234567890123456789012";

const archivedOpener = (popupId: string) =>
  ({ id: CREATIVE_ID, surveyId: null, popupId, archivedAt: new Date() }) as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("restoreCreative: an opener's Pop-up", () => {
  test("unlinks an archived Pop-up the opener opens", async () => {
    vi.mocked(lockCreativeRecord).mockResolvedValue(archivedOpener("popup-a"));
    vi.mocked(getDestinationPopupIssue).mockResolvedValue("archived");

    await restoreCreative(CREATIVE_ID, WORKSPACE_ID, null, "popup-a");

    expect(updateCreativeLifecycleColumns).toHaveBeenCalledWith({}, CREATIVE_ID, WORKSPACE_ID, {
      status: "draft",
      archivedAt: null,
      popupId: null,
    });
  });

  test("rechecks a Pop-up the opener was relinked to before its lock, and unlinks it when archived", async () => {
    vi.mocked(lockCreativeRecord).mockResolvedValue(archivedOpener("popup-b"));
    vi.mocked(getDestinationPopupIssue).mockImplementation((_tx, popupId) =>
      Promise.resolve(popupId === "popup-b" ? "archived" : null)
    );

    await restoreCreative(CREATIVE_ID, WORKSPACE_ID, null, "popup-a");

    expect(getDestinationPopupIssue).toHaveBeenLastCalledWith({}, "popup-b", {
      workspaceId: WORKSPACE_ID,
      creativeId: CREATIVE_ID,
    });
    expect(updateCreativeLifecycleColumns).toHaveBeenCalledTimes(1);
    expect(updateCreativeLifecycleColumns).toHaveBeenCalledWith({}, CREATIVE_ID, WORKSPACE_ID, {
      status: "draft",
      archivedAt: null,
      popupId: null,
    });
  });

  test("keeps a Pop-up the opener was relinked to when it can still be opened", async () => {
    vi.mocked(lockCreativeRecord).mockResolvedValue(archivedOpener("popup-b"));
    vi.mocked(getDestinationPopupIssue).mockResolvedValue(null);

    await restoreCreative(CREATIVE_ID, WORKSPACE_ID, null, "popup-a");

    expect(updateCreativeLifecycleColumns).toHaveBeenCalledWith({}, CREATIVE_ID, WORKSPACE_ID, {
      status: "draft",
      archivedAt: null,
    });
  });
});
