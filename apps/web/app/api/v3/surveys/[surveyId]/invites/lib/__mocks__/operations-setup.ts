import { beforeEach, vi } from "vitest";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { applyRateLimit, reserveRateLimitUsage } from "@/modules/core/rate-limit/helpers";
import {
  type TSurveyInviteRecord,
  type TSurveyInviteSurvey,
  getSurveyInviteSurvey,
} from "@/modules/survey-invites/lib/service";

/**
 * The operations decide who may act, which refusal each module result becomes, what the response carries
 * (the link only for a writer) and what the audit event records. The survey invites module, the workspace
 * gate, the permission engine and the limiter are mocked at their boundaries; which rows a write leaves is
 * `invites.integration.test.ts`'s subject.
 */

vi.mock("server-only", () => ({}));
// The list fingerprints its filters; `vitestSetup.ts` replaces `createHash` with a stub `.update()` can't run.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) },
}));
vi.mock("@/app/api/v3/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/auth")>()),
  requireV3WorkspaceAccess: vi.fn(),
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn(),
  applyIPRateLimit: vi.fn(),
  reserveRateLimitUsage: vi.fn(),
  settleRateLimitUsage: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/in-flight", () => ({
  acquireInFlightSlot: vi.fn(),
  releaseInFlightSlot: vi.fn(),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: (action: string, targetType: string) => ({ action, targetType }),
}));
vi.mock("@/modules/survey-invites/lib/service", () => ({
  getSurveyInviteSurvey: vi.fn(),
  getSurveyInvite: vi.fn(),
  createSurveyInvites: vi.fn(),
}));
vi.mock("@/modules/survey-invites/lib/changes", () => ({
  updateSurveyInvite: vi.fn(),
  revokeSurveyInvite: vi.fn(),
  deleteSurveyInvite: vi.fn(),
}));
vi.mock("@/modules/survey-invites/lib/list", () => ({ listSurveyInvites: vi.fn() }));
vi.mock("@/modules/survey-invites/lib/token", () => ({
  buildSurveyInviteLink: (tokenEncrypted: string) => `https://surveys.example.com/i/${tokenEncrypted}`,
}));

export const { requireV3WorkspaceAccess } = await import("@/app/api/v3/lib/auth");

export const SURVEY_ID = "clsurvey0000000000000000a";
export const INVITE_ID = "clinvite00000000000000000";
const WORKSPACE_ID = "clworkspace0000000000000a";

const SURVEY: TSurveyInviteSurvey = {
  id: SURVEY_ID,
  workspaceId: WORKSPACE_ID,
  type: "link",
  archived: false,
  embeddedFields: [],
  elementIds: new Set(),
  surveyLinkId: "clsurveylink000000000000a",
};

export const LINK_ID = "cllink0000000000000000000";

export const invite = (overrides: Partial<TSurveyInviteRecord> = {}): TSurveyInviteRecord => ({
  id: INVITE_ID,
  surveyId: SURVEY_ID,
  tokenEncrypted: "token-1",
  embeddedData: { plan: "pro" },
  contactId: null,
  externalReference: "crm-1",
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  status: "created",
  distributionId: LINK_ID,
  source: "api",
  workflowId: null,
  createdAt: new Date("2026-05-01T08:00:00.000Z"),
  updatedAt: new Date("2026-05-01T08:00:00.000Z"),
  ...overrides,
});

export const ctx = (auditLog?: TV3AuditLog) => ({
  authentication: { user: { id: "user_1" } } as never,
  requestId: "req_1",
  instance: `/api/v3/surveys/${SURVEY_ID}/invites`,
  auditLog,
});

/** The permissions the caller holds; every other check is denied. */
let granted: Set<string>;
export const grant = (...actions: string[]) => {
  granted = new Set(actions);
};

export const json = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeEach(() => {
  vi.clearAllMocks();
  grant("workspace.read", "workspace.write", "survey.response_read", "survey.write");
  vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(granted.has(action)));
  vi.mocked(requireV3WorkspaceAccess).mockImplementation((_auth, workspaceId, level) =>
    Promise.resolve(
      granted.has(level === "read" ? "workspace.read" : "workspace.write")
        ? { workspaceId, organizationId: "org_1" }
        : Response.json({ status: 403 }, { status: 403 })
    )
  );
  vi.mocked(getSurveyInviteSurvey).mockResolvedValue(SURVEY);
  vi.mocked(applyRateLimit).mockResolvedValue(undefined as never);
  vi.mocked(reserveRateLimitUsage).mockResolvedValue({ reservation: "r1" } as never);
});
