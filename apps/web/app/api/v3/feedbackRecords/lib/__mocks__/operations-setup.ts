import { beforeEach, vi } from "vitest";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { can } from "@/lib/authorization";
import {
  getFeedbackDirectoriesByWorkspaceId,
  getFeedbackDirectoryAuthContext,
} from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import type { FeedbackRecordData } from "@/modules/hub/types";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() })) },
}));

vi.mock("@/app/api/v3/lib/auth", () => ({
  getV3AuthorizationActor: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsFeedbackDirectoriesEnabled: vi.fn() }));
vi.mock("@/modules/ee/feedback-directory/lib/feedback-directory", () => ({
  getFeedbackDirectoriesByWorkspaceId: vi.fn(),
  getFeedbackDirectoryAuthContext: vi.fn(),
}));
vi.mock("@/modules/hub/service", () => ({
  listFeedbackRecords: vi.fn(),
  countFeedbackRecords: vi.fn(),
  createFeedbackRecordsBatch: vi.fn(),
  retrieveFeedbackRecord: vi.fn(),
  createFeedbackRecord: vi.fn(),
  deleteFeedbackRecord: vi.fn(),
  semanticSearchFeedbackRecords: vi.fn(),
  findSimilarFeedbackRecords: vi.fn(),
  updateFeedbackRecord: vi.fn(),
}));

export const workspaceId = "clxx1234567890123456789012";
export const directoryId = "clfd1234567890123456789012";
export const otherDirectoryId = "clfd9999999999999999999999";
export const context: V3WorkspaceContext = { workspaceId, organizationId: "org_1" };
export const instance = "/api/mcp";
export const requestId = "req_1";
export const base = { authentication: null, workspaceId, requestId, instance };

export const record: FeedbackRecordData = {
  id: "019fa338-f494-7384-b34e-01739783d280",
  collected_at: "2026-07-01T00:00:00.000Z",
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
  field_id: "q1",
  field_type: "text",
  source_type: "survey",
  submission_id: "sub-1",
  tenant_id: directoryId,
  value_text: "Love it",
};

// A person-shaped principal, as an OAuth/MCP token produces. The shared `base` passes `authentication:
// null`, which the mutation-role gate skips, so these are used where the caller's role is the subject.
export const sessionAuth = { user: { id: "user_1" } } as TV3Authentication;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(context);
  vi.mocked(getV3AuthorizationActor).mockImplementation((authentication) => {
    if (authentication && "apiKeyId" in authentication && authentication.apiKeyId) {
      return { type: "apiKey", id: authentication.apiKeyId };
    }
    return { type: "user", id: "user_1" };
  });
  vi.mocked(can).mockResolvedValue(true);
  vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(true);
  vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([{ id: directoryId, name: "Support" }]);
  // Unshared by default, so only the tests that opt into sharing exercise the ENG-2189 rule.
  vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
    organizationId: context.organizationId,
    workspaceIds: [workspaceId],
    isArchived: false,
  });
});
