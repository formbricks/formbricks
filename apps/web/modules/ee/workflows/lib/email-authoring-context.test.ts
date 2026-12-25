import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getWorkflowEmailAuthoringContext } from "./email-authoring-context";

const {
  mockGetSession,
  mockGetWorkflowById,
  mockGetWorkspaceMembers,
  mockGetUserEmail,
  mockGetUserLocale,
  mockGetSurvey,
  mockCanReadSurveyInWorkspace,
  mockGetIsContactsEnabled,
  mockGetOrganizationIdFromWorkspaceId,
  mockGetContactDirectoryUploadDestination,
  mockCanManageBrandKits,
} = vi.hoisted(() => ({
  mockCanManageBrandKits: vi.fn(),
  mockGetContactDirectoryUploadDestination: vi.fn(),
  mockGetIsContactsEnabled: vi.fn(),
  mockGetOrganizationIdFromWorkspaceId: vi.fn(),
  mockGetSession: vi.fn(),
  mockGetWorkflowById: vi.fn(),
  mockGetWorkspaceMembers: vi.fn(),
  mockGetUserEmail: vi.fn(),
  mockGetUserLocale: vi.fn(),
  mockGetSurvey: vi.fn(),
  mockCanReadSurveyInWorkspace: vi.fn(),
}));

vi.mock("@formbricks/workflows/server", () => ({
  createWorkflowsService: () => ({ getWorkflowById: mockGetWorkflowById }),
}));
// Keep ZWorkflowDefinition real so trigger surveyId parsing is exercised end-to-end.
vi.mock("@/lib/constants", () => ({ MAIL_FROM: undefined, DEFAULT_LOCALE: "en-US" }));
vi.mock("@/lib/env", () => ({ env: { WORKFLOW_HTTP_REQUEST_TIMEOUT_MS: 45_000 } }));
vi.mock("@/lib/workspace/service", () => ({ getWorkspaceMembers: mockGetWorkspaceMembers }));
vi.mock("@/modules/ee/workflows/lib/webhook/token", () => ({ webhookTokenIssuer: {} }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/modules/survey/editor/lib/user", () => ({
  getUserEmail: mockGetUserEmail,
  getUserLocale: mockGetUserLocale,
}));
vi.mock("@/modules/survey/lib/survey", () => ({ getSurvey: mockGetSurvey }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mockGetIsContactsEnabled }));
vi.mock("@/modules/ee/contacts/directories/lib/directory-service", () => ({
  getContactDirectoryUploadDestination: mockGetContactDirectoryUploadDestination,
}));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mockGetOrganizationIdFromWorkspaceId,
}));
vi.mock("@/modules/survey/lib/survey-auth", () => ({
  canReadSurveyInWorkspace: mockCanReadSurveyInWorkspace,
}));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ canManageBrandKits: mockCanManageBrandKits }));

const WORKSPACE_ID = "cm9zr4wsp000508l8y6nh9r2v";
const SURVEY_ID = "cm9zr4mps000008l8btfy1vtz";

const definitionForSurvey = (surveyId: string) => ({
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: {
    id: "trigger",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId, endingCardIds: [] },
  },
  nodes: [],
  edges: [],
});

describe("getWorkflowEmailAuthoringContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedPrisma(prisma).organization.findUnique.mockResolvedValue({ displayTimeZone: "Europe/Berlin" });
    mockGetSession.mockResolvedValue({ user: { id: "user1" } });
    mockGetWorkflowById.mockResolvedValue({
      id: "wf1",
      workspaceId: WORKSPACE_ID,
      definition: definitionForSurvey(SURVEY_ID),
    });
    mockGetWorkspaceMembers.mockResolvedValue([{ name: "Alice", email: "alice@example.com" }]);
    mockGetUserEmail.mockResolvedValue("me@example.com");
    mockGetUserLocale.mockResolvedValue("de-DE");
    mockGetSurvey.mockResolvedValue({ id: SURVEY_ID, workspaceId: WORKSPACE_ID, blocks: [] });
    mockCanReadSurveyInWorkspace.mockResolvedValue(true);
    mockGetOrganizationIdFromWorkspaceId.mockResolvedValue("org1");
    mockGetIsContactsEnabled.mockResolvedValue(false);
    mockGetContactDirectoryUploadDestination.mockResolvedValue(null);
    mockCanManageBrandKits.mockResolvedValue(false);
  });

  test("says whether the organization has the contacts licence, for the @ picker's Contact ID", async () => {
    mockGetIsContactsEnabled.mockResolvedValue(true);

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(mockGetIsContactsEnabled).toHaveBeenCalledWith("org1");
    expect(ctx.isContactsEnabled).toBe(true);
    // A Create invite step's picked expiry date reads in the organization's display time zone.
    expect(ctx.displayTimeZone).toBe("Europe/Berlin");
  });

  test("names the workspace's contact directory for the Contact card, linking owners and managers to it", async () => {
    mockGetIsContactsEnabled.mockResolvedValue(true);
    mockGetContactDirectoryUploadDestination.mockResolvedValue({ name: "Customers", workspaceNames: ["A"] });

    const member = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });
    expect(member.contactDirectory).toEqual({ name: "Customers", settingsHref: null });

    const manager = await getWorkflowEmailAuthoringContext({
      workflowId: "wf1",
      workspaceId: WORKSPACE_ID,
      isOwnerOrManager: true,
    });
    expect(manager.contactDirectory).toEqual({
      name: "Customers",
      settingsHref: "/organizations/org1/settings/contact-directories",
    });

    mockGetIsContactsEnabled.mockResolvedValue(false);
    const unlicensed = await getWorkflowEmailAuthoringContext({
      workflowId: "wf1",
      workspaceId: WORKSPACE_ID,
    });
    expect(unlicensed.contactDirectory).toBeNull();
  });

  test("says how long a waiting HTTP request step waits, from the configured timeout", async () => {
    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });
    expect(ctx.httpRequestTimeoutSeconds).toBe(45);

    mockGetSession.mockResolvedValue(null);
    const signedOut = await getWorkflowEmailAuthoringContext({
      workflowId: "wf1",
      workspaceId: WORKSPACE_ID,
    });
    expect(signedOut.httpRequestTimeoutSeconds).toBe(45);
  });

  test("reads as no contacts licence without a session", async () => {
    mockGetSession.mockResolvedValue(null);

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(ctx.isContactsEnabled).toBe(false);
  });

  test("says whether the viewer may edit the organization's brand kits, for the Brand kit card's link", async () => {
    mockCanManageBrandKits.mockResolvedValue(true);
    const manager = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });
    expect(mockCanManageBrandKits).toHaveBeenCalledWith({ type: "user", id: "user1" }, "org1");
    expect(manager).toMatchObject({ organizationId: "org1", canEditBrandKits: true });

    mockCanManageBrandKits.mockResolvedValue(false);
    const member = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });
    expect(member.canEditBrandKits).toBe(false);

    mockGetSession.mockResolvedValue(null);
    const signedOut = await getWorkflowEmailAuthoringContext({
      workflowId: "wf1",
      workspaceId: WORKSPACE_ID,
    });
    expect(signedOut).toMatchObject({ organizationId: null, canEditBrandKits: false });
  });

  test("returns the bound survey + member/user/sender context for a same-workspace survey", async () => {
    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(ctx.survey).toMatchObject({ id: SURVEY_ID, workspaceId: WORKSPACE_ID });
    expect(ctx.teamMemberDetails).toEqual([{ name: "Alice", email: "alice@example.com" }]);
    expect(ctx.userEmail).toBe("me@example.com");
    expect(ctx.locale).toBe("de-DE");
  });

  test("offers only the members who can access the workspace (ENG-2186)", async () => {
    // Same source as the enable gate and the runner backstop (`getWorkspaceMembers`), so the picker
    // can never offer an address the runtime would then refuse — someone whose team lost access to
    // this workspace simply is not in the list.
    mockGetWorkspaceMembers.mockResolvedValue([{ name: "Alice", email: "alice@example.com" }]);

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(mockGetWorkspaceMembers).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(ctx.teamMemberDetails).toEqual([{ name: "Alice", email: "alice@example.com" }]);
  });

  test("drops a survey that belongs to another workspace (IDOR guard)", async () => {
    mockGetSurvey.mockResolvedValue({ id: SURVEY_ID, workspaceId: "other-workspace", blocks: [] });

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(ctx.survey).toBeNull();
    // The rest of the context still loads so the form can render (degraded to plain inputs).
    expect(ctx.userEmail).toBe("me@example.com");
  });

  test("never loads a bound survey the viewer may not read, e.g. another member's restricted survey (ENG-3282)", async () => {
    mockCanReadSurveyInWorkspace.mockResolvedValue(false);

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(mockCanReadSurveyInWorkspace).toHaveBeenCalledWith(WORKSPACE_ID, SURVEY_ID);
    // Treated exactly like a missing survey: nothing of it — not even the title — reaches the client.
    expect(ctx.survey).toBeNull();
    expect(mockGetSurvey).not.toHaveBeenCalled();
    expect(ctx.userEmail).toBe("me@example.com");
    expect(ctx.teamMemberDetails).toEqual([{ name: "Alice", email: "alice@example.com" }]);
  });

  test("returns a null survey when the workflow has no survey bound", async () => {
    mockGetWorkflowById.mockResolvedValue({
      id: "wf1",
      workspaceId: WORKSPACE_ID,
      definition: definitionForSurvey(""),
    });

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(ctx.survey).toBeNull();
    expect(mockGetSurvey).not.toHaveBeenCalled();
  });

  test("drops context for a workflow that belongs to another workspace", async () => {
    mockGetWorkflowById.mockResolvedValue({
      id: "wf1",
      workspaceId: "other-workspace",
      definition: definitionForSurvey(SURVEY_ID),
    });

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(ctx.survey).toBeNull();
    expect(ctx.teamMemberDetails).toEqual([]);
    expect(mockGetSurvey).not.toHaveBeenCalled();
  });

  test("falls back to the app default sender when MAIL_FROM is unset", async () => {
    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });
    expect(ctx.mailFrom).toBe("noreply@formbricks.com");
  });

  test("returns an empty context when there is no session", async () => {
    mockGetSession.mockResolvedValue(null);

    const ctx = await getWorkflowEmailAuthoringContext({ workflowId: "wf1", workspaceId: WORKSPACE_ID });

    expect(ctx.survey).toBeNull();
    expect(ctx.userEmail).toBe("");
    expect(mockGetWorkflowById).not.toHaveBeenCalled();
  });
});
