import { base, context, directoryId, record, sessionAuth, workspaceId } from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { getFeedbackDirectoryAuthContext } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { deleteFeedbackRecord, retrieveFeedbackRecord, updateFeedbackRecord } from "@/modules/hub/service";
import { deleteV3FeedbackRecord, updateV3FeedbackRecord } from "./operations";

// Carries an `organizationId` because the mutation gate compares the *key's* organization against the
// dataset's — a fixture without one would let that check pass vacuously.
const apiKeyAuth = {
  apiKeyId: "key_1",
  organizationId: context.organizationId,
} as unknown as TV3Authentication;
const foreignOrgApiKeyAuth = {
  apiKeyId: "key_2",
  organizationId: "org_other",
} as unknown as TV3Authentication;

// ENG-1770: a dataset is shared by every workspace it is assigned to, and its records carry no workspace
// of their own. Resolving the tenant and asserting ownership prove a record sits in one of the caller's
// datasets — not that it is their workspace's record — so changing one is organization-level.
describe("feedback record mutation role (ENG-1770)", () => {
  const updateArgs = {
    ...base,
    authentication: sessionAuth,
    feedbackRecordId: record.id,
    body: { value_text: "x" },
  };
  const deleteArgs = { ...base, authentication: sessionAuth, feedbackRecordId: record.id };

  beforeEach(() => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({ data: record, error: null });
    vi.mocked(updateFeedbackRecord).mockResolvedValue({ data: record, error: null });
    vi.mocked(deleteFeedbackRecord).mockResolvedValue({ data: { deleted: true }, error: null });
  });

  test("asks for an organization owner or manager, with no workspace-team fallback", async () => {
    await updateV3FeedbackRecord(updateArgs);

    expect(can).toHaveBeenCalledWith({ type: "user", id: "user_1" }, "feedbackDirectoryAssignment.read", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: directoryId,
      workspaceId,
    });
    expect(can).toHaveBeenCalledWith({ type: "user", id: "user_1" }, "organization.manage", {
      type: "organization",
      id: context.organizationId,
    });
  });

  test("refuses an update from a workspace member who is not an owner or manager", async () => {
    vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(action !== "organization.manage"));

    const response = await updateV3FeedbackRecord(updateArgs);

    expect(response.status).toBe(403);
    // Runs before the record is fetched, so a refusal cannot double as an existence oracle.
    expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
    expect(updateFeedbackRecord).not.toHaveBeenCalled();
  });

  test("refuses a delete from a workspace member who is not an owner or manager", async () => {
    vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(action !== "organization.manage"));

    const response = await deleteV3FeedbackRecord(deleteArgs);

    expect(response.status).toBe(403);
    expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
    expect(deleteFeedbackRecord).not.toHaveBeenCalled();
  });

  test("lets an organization owner or manager update and delete", async () => {
    const updated = await updateV3FeedbackRecord(updateArgs);
    const deleted = await deleteV3FeedbackRecord(deleteArgs);

    expect(updated.status).toBe(200);
    expect(deleted.status).toBe(204);
  });

  // An API key has no organization role, so it takes the equivalent rule instead: it may mutate only a
  // dataset assigned to exactly one workspace (ENG-2189).
  test("lets an API key delete in a dataset assigned only to its workspace", async () => {
    const deleted = await deleteV3FeedbackRecord({ ...deleteArgs, authentication: apiKeyAuth });

    expect(deleted.status).toBe(204);
    expect(can).toHaveBeenCalledWith({ type: "apiKey", id: "key_1" }, "feedbackDirectoryAssignment.manage", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: directoryId,
      workspaceId,
    });
    expect(can).not.toHaveBeenCalledWith(expect.anything(), "organization.manage", expect.anything());
  });

  // The positive control for update: without it, a regression refusing every API-key update would still
  // pass, since the only other update case asserts a refusal.
  test("lets an API key update in a dataset assigned only to its workspace", async () => {
    const updated = await updateV3FeedbackRecord({ ...updateArgs, authentication: apiKeyAuth });

    expect(updated.status).toBe(200);
    expect(can).toHaveBeenCalledWith({ type: "apiKey", id: "key_1" }, "feedbackDirectoryAssignment.write", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: directoryId,
      workspaceId,
    });
    expect(can).not.toHaveBeenCalledWith(expect.anything(), "organization.manage", expect.anything());
  });

  describe("API key in a shared dataset (ENG-2189)", () => {
    beforeEach(() => {
      vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
        organizationId: context.organizationId,
        workspaceIds: [workspaceId, "clwb1234567890123456789012"],
        isArchived: false,
      });
    });

    test("refuses a delete, before the record is looked up", async () => {
      const response = await deleteV3FeedbackRecord({ ...deleteArgs, authentication: apiKeyAuth });

      expect(response.status).toBe(403);
      // The no-oracle ordering has to survive the change: a refused caller learns nothing about ids.
      expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
      expect(deleteFeedbackRecord).not.toHaveBeenCalled();
    });

    test("refuses an update too", async () => {
      const response = await updateV3FeedbackRecord({ ...updateArgs, authentication: apiKeyAuth });

      expect(response.status).toBe(403);
      // The no-oracle ordering has to survive the change: a refused caller learns nothing about ids.
      expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
      expect(updateFeedbackRecord).not.toHaveBeenCalled();
    });

    // The body is the whole user interface for an MCP agent, so the actionable wording is pinned.
    test("explains that the dataset is shared rather than refusing generically", async () => {
      const response = await deleteV3FeedbackRecord({ ...deleteArgs, authentication: apiKeyAuth });
      const problem = await response.json();

      expect(problem.detail).toContain("shared by more than one workspace");
    });
  });

  // Defense in depth: each is already implied by how the dataset was resolved, but the values are in hand
  // and the gateway's twin asserts them, so relying on the transitive invariant would be the same bug
  // class as ENG-1980. None of them is a sharing problem, so none may claim to be one — an integrator told
  // to "assign this dataset to a single workspace" would be chasing a problem they do not have.
  //
  // The organization case is compared against the *key's* org: asserting the dataset's org against
  // `resolution.organizationId` would compare two values that are only equal because of the invariant
  // being distrusted, so it would assert nothing at all.
  test.each([
    ["the dataset cannot be resolved", null, apiKeyAuth],
    [
      "the dataset belongs to another organization",
      { organizationId: "org_other", workspaceIds: [workspaceId], isArchived: false },
      apiKeyAuth,
    ],
    [
      "the key belongs to another organization",
      { organizationId: context.organizationId, workspaceIds: [workspaceId], isArchived: false },
      foreignOrgApiKeyAuth,
    ],
    [
      "the dataset is archived",
      { organizationId: context.organizationId, workspaceIds: [workspaceId], isArchived: true },
      apiKeyAuth,
    ],
    [
      "the dataset's sole workspace is not the caller's",
      {
        organizationId: context.organizationId,
        workspaceIds: ["clwz1234567890123456789012"],
        isArchived: false,
      },
      apiKeyAuth,
    ],
  ])("refuses an API-key delete when %s, without blaming sharing", async (_name, directory, auth) => {
    vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue(directory);

    const response = await deleteV3FeedbackRecord({ ...deleteArgs, authentication: auth });
    const problem = await response.json();

    expect(response.status).toBe(403);
    expect(problem.detail).not.toContain("shared by more than one workspace");
    // The no-oracle ordering must hold for each refusal reason too.
    expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
    expect(deleteFeedbackRecord).not.toHaveBeenCalled();
  });

  test.each([
    ["the dataset cannot be resolved", null, apiKeyAuth],
    [
      "the dataset belongs to another organization",
      { organizationId: "org_other", workspaceIds: [workspaceId], isArchived: false },
      apiKeyAuth,
    ],
    [
      "the key belongs to another organization",
      { organizationId: context.organizationId, workspaceIds: [workspaceId], isArchived: false },
      foreignOrgApiKeyAuth,
    ],
    [
      "the dataset is archived",
      { organizationId: context.organizationId, workspaceIds: [workspaceId], isArchived: true },
      apiKeyAuth,
    ],
    [
      "the dataset's sole workspace is not the caller's",
      {
        organizationId: context.organizationId,
        workspaceIds: ["clwz1234567890123456789012"],
        isArchived: false,
      },
      apiKeyAuth,
    ],
  ])("refuses an API-key update when %s, without blaming sharing", async (_name, directory, auth) => {
    vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue(directory);

    const response = await updateV3FeedbackRecord({ ...updateArgs, authentication: auth });
    const problem = await response.json();

    expect(response.status).toBe(403);
    expect(problem.detail).not.toContain("shared by more than one workspace");
    // The no-oracle ordering must hold for each refusal reason too.
    expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
    expect(updateFeedbackRecord).not.toHaveBeenCalled();
  });

  // The API key above is the only shape routed to the sharing rule instead of the organization role.
  // Anything else that resolves to no user is refused rather than admitted by the absence of a field —
  // the dispatch has to stay an allowlist.
  test.each([
    ["no principal", null],
    ["a session with no user id", { user: {} } as TV3Authentication],
    ["an unknown principal shape", { serviceId: "svc_1" } as unknown as TV3Authentication],
  ])("refuses %s", async (_name, authentication) => {
    const response = await deleteV3FeedbackRecord({ ...deleteArgs, authentication });

    expect(response.status).toBe(403);
    expect(deleteFeedbackRecord).not.toHaveBeenCalled();
  });
});
