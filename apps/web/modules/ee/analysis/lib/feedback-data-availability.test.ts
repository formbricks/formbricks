import { beforeEach, describe, expect, test, vi } from "vitest";
import { getFeedbackSourcesWithMappings } from "@/lib/feedback-source/service";
import { hasWorkspaceFeedbackRecords } from "@/modules/ee/analysis/lib/feedback-records";
import { getAuthorizedWorkspaceFeedbackDirectories } from "@/modules/ee/unify-feedback/lib/access";
import { getFeedbackDataAvailability } from "./feedback-data-availability";

vi.mock("@/lib/feedback-source/service", () => ({
  getFeedbackSourcesWithMappings: vi.fn(),
}));
vi.mock("@/modules/ee/analysis/lib/feedback-records", () => ({
  hasWorkspaceFeedbackRecords: vi.fn(),
}));
vi.mock("@/modules/ee/unify-feedback/lib/access", () => ({
  getAuthorizedWorkspaceFeedbackDirectories: vi.fn(),
}));

const workspaceId = "ws-1";
const userId = "user-1";
const sources = [{ id: "src-1" }] as never;

describe("getFeedbackDataAvailability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hasWorkspaceFeedbackRecords).mockResolvedValue(false);
  });

  test("returns 'no-directory' when the workspace has no directories", async () => {
    vi.mocked(getAuthorizedWorkspaceFeedbackDirectories).mockResolvedValue([] as never);
    vi.mocked(getFeedbackSourcesWithMappings).mockResolvedValue(sources);

    const result = await getFeedbackDataAvailability(userId, workspaceId);

    expect(result).toEqual({ status: "no-directory", directories: [], feedbackSources: sources });
  });

  test("fetches directories and sources for the given workspace in parallel", async () => {
    vi.mocked(getAuthorizedWorkspaceFeedbackDirectories).mockResolvedValue([] as never);
    vi.mocked(getFeedbackSourcesWithMappings).mockResolvedValue(sources);

    await getFeedbackDataAvailability(userId, workspaceId);

    expect(getAuthorizedWorkspaceFeedbackDirectories).toHaveBeenCalledWith(userId, workspaceId);
    expect(getFeedbackSourcesWithMappings).toHaveBeenCalledWith(workspaceId);
  });

  // ENG-3794: the Hub probe used to wait for the authorization checks to finish before it started.
  test("starts the records probe while authorization is still running", async () => {
    let finishAuthorization: (directories: never) => void = () => undefined;
    vi.mocked(getAuthorizedWorkspaceFeedbackDirectories).mockReturnValue(
      new Promise((resolve) => {
        finishAuthorization = resolve;
      })
    );
    vi.mocked(getFeedbackSourcesWithMappings).mockResolvedValue(sources);
    vi.mocked(hasWorkspaceFeedbackRecords).mockResolvedValue(true);

    const pending = getFeedbackDataAvailability(userId, workspaceId);

    expect(hasWorkspaceFeedbackRecords).toHaveBeenCalledWith(workspaceId);

    finishAuthorization([{ id: "dir-1" }] as never);
    await expect(pending).resolves.toMatchObject({ status: "ready" });
  });

  test("fails, rather than reporting availability, when authorization refuses the caller", async () => {
    vi.mocked(getAuthorizedWorkspaceFeedbackDirectories).mockRejectedValue(new Error("forbidden"));
    vi.mocked(getFeedbackSourcesWithMappings).mockResolvedValue(sources);
    vi.mocked(hasWorkspaceFeedbackRecords).mockResolvedValue(true);

    await expect(getFeedbackDataAvailability(userId, workspaceId)).rejects.toThrow("forbidden");
  });

  test("returns 'ready' when directories exist and they contain feedback records", async () => {
    const directories = [{ id: "dir-1" }, { id: "dir-2" }] as never;
    vi.mocked(getAuthorizedWorkspaceFeedbackDirectories).mockResolvedValue(directories);
    vi.mocked(getFeedbackSourcesWithMappings).mockResolvedValue(sources);
    vi.mocked(hasWorkspaceFeedbackRecords).mockResolvedValue(true);

    const result = await getFeedbackDataAvailability(userId, workspaceId);

    expect(hasWorkspaceFeedbackRecords).toHaveBeenCalledWith(workspaceId);
    expect(result).toEqual({
      status: "ready",
      directories,
      feedbackSources: sources,
      hasFeedbackRecords: true,
    });
  });

  test("returns 'no-records' when directories exist but contain no feedback records", async () => {
    const directories = [{ id: "dir-1" }] as never;
    vi.mocked(getAuthorizedWorkspaceFeedbackDirectories).mockResolvedValue(directories);
    vi.mocked(getFeedbackSourcesWithMappings).mockResolvedValue(sources);
    vi.mocked(hasWorkspaceFeedbackRecords).mockResolvedValue(false);

    const result = await getFeedbackDataAvailability(userId, workspaceId);

    expect(result).toEqual({
      status: "no-records",
      directories,
      feedbackSources: sources,
      hasFeedbackRecords: false,
    });
  });
});
