import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TSurveyInviteSurvey } from "@/modules/survey-invites/lib/service";
import { type TWorkflowInviteRequest, checkWorkflowInvite, createWorkflowInvite } from "./invite-effects";

const {
  getSurveyInviteSurvey,
  findNotWorkspaceVisibleSurveyIds,
  createSurveyInvites,
  planSurveyInvites,
  getSurveyInviteByExternalReference,
  findContactEmail,
} = vi.hoisted(() => ({
  findContactEmail: vi.fn(),
  getSurveyInviteSurvey: vi.fn(),
  findNotWorkspaceVisibleSurveyIds: vi.fn(),
  createSurveyInvites: vi.fn(),
  planSurveyInvites: vi.fn(),
  getSurveyInviteByExternalReference: vi.fn(),
}));

vi.mock("@/modules/survey-invites/lib/service", () => ({
  getSurveyInviteSurvey,
  createSurveyInvites,
  planSurveyInvites,
  getSurveyInviteByExternalReference,
}));
vi.mock("@/lib/survey/visibility/outbound", () => ({ findNotWorkspaceVisibleSurveyIds }));
vi.mock("@formbricks/database", () => ({ prisma: { contactAttribute: { findFirst: findContactEmail } } }));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));
vi.mock("@/modules/survey-invites/lib/token", () => ({
  buildSurveyInviteLink: (tokenEncrypted: string) => `https://surveys.example.com/i/plain-${tokenEncrypted}`,
}));

const survey: TSurveyInviteSurvey = {
  id: "survey_1",
  workspaceId: "ws_1",
  type: "link",
  archived: false,
  embeddedFields: [],
  elementIds: new Set(),
  surveyLinkId: "link_1",
};

const request: TWorkflowInviteRequest = {
  workspaceId: "ws_1",
  organizationId: "org_1",
  workflowId: "wf_1",
  surveyId: "survey_1",
  distributionId: "link_1",
  row: { externalReference: "ticket-42", contact: { email: "pat@example.com" } },
  onContactNotFound: "createWithoutContact",
};

const expiresAt = new Date("2027-01-01T00:00:00.000Z");
const refused = { ok: false, reason: "contacts_not_entitled" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  getSurveyInviteSurvey.mockResolvedValue(survey);
  findNotWorkspaceVisibleSurveyIds.mockResolvedValue([]);
  findContactEmail.mockResolvedValue({ value: "pat@example.com" });
});

describe.each([
  ["createWorkflowInvite", createWorkflowInvite],
  ["checkWorkflowInvite", checkWorkflowInvite],
])("%s", (_, invite) => {
  test("reports the survey missing when it isn't in the run's workspace, and writes nothing", async () => {
    getSurveyInviteSurvey.mockResolvedValue(null);

    expect(await invite(request)).toEqual({ kind: "survey_missing" });
    expect(getSurveyInviteSurvey).toHaveBeenCalledWith("survey_1", "ws_1");
    expect(createSurveyInvites).not.toHaveBeenCalled();
  });

  test("refuses a survey restricted to some people, and writes nothing", async () => {
    findNotWorkspaceVisibleSurveyIds.mockResolvedValue(["survey_1"]);

    expect(await invite(request)).toEqual({ kind: "survey_restricted" });
    expect(createSurveyInvites).not.toHaveBeenCalled();
  });

  test("passes on the invites module's refusal", async () => {
    createSurveyInvites.mockResolvedValue(refused);
    planSurveyInvites.mockResolvedValue(refused);

    expect(await invite(request)).toEqual({ kind: "refused", result: refused });
  });
});

describe("createWorkflowInvite", () => {
  test("creates one invite attributed to the workflow and returns it with its bare link", async () => {
    createSurveyInvites.mockResolvedValue({
      ok: true,
      invites: [
        {
          invite: { id: "inv_1", contactId: "contact_1", expiresAt, tokenEncrypted: "enc" },
          created: true,
        },
      ],
    });

    const outcome = await createWorkflowInvite(request);

    expect(outcome).toEqual({
      kind: "created",
      inviteId: "inv_1",
      created: true,
      contactId: "contact_1",
      contactEmail: "pat@example.com",
      expiresAt,
      bareLink: "https://surveys.example.com/i/plain-enc",
    });
    // The contact's email attribute, read by the contact the invites operation found.
    expect(findContactEmail).toHaveBeenCalledWith({
      where: { contactId: "contact_1", attributeKey: { key: "email" } },
      select: { value: true },
    });
    expect(createSurveyInvites).toHaveBeenCalledWith(
      expect.objectContaining({
        survey,
        organizationId: "org_1",
        distributionId: "link_1",
        rows: [request.row],
        onContactNotFound: "createWithoutContact",
        source: "workflow",
        workflowId: "wf_1",
        maxRows: 1,
      })
    );
  });
});

describe("checkWorkflowInvite", () => {
  const plannedRow = { contactId: "contact_new", expiresAt: null, externalReference: "ticket-42" };

  test("reports the invite the external reference already has, with its values, and the placeholder link", async () => {
    planSurveyInvites.mockResolvedValue({ ok: true, rows: [plannedRow] });
    getSurveyInviteByExternalReference.mockResolvedValue({
      id: "inv_old",
      contactId: "contact_old",
      expiresAt,
    });

    const outcome = await checkWorkflowInvite(request);

    expect(outcome).toEqual({
      kind: "would_create",
      existingInviteId: "inv_old",
      contactId: "contact_old",
      contactEmail: "pat@example.com",
      expiresAt,
      bareLink: "https://surveys.example.com/i/TEST-RUN",
    });
    expect(getSurveyInviteByExternalReference).toHaveBeenCalledWith("survey_1", "ticket-42");
    expect(createSurveyInvites).not.toHaveBeenCalled();
  });

  test("reports the planned row's values when the reference has no invite yet", async () => {
    planSurveyInvites.mockResolvedValue({ ok: true, rows: [plannedRow] });
    getSurveyInviteByExternalReference.mockResolvedValue(null);

    expect(await checkWorkflowInvite(request)).toMatchObject({
      existingInviteId: null,
      contactId: "contact_new",
      expiresAt: null,
    });
  });

  test("looks nothing up for a row without an external reference", async () => {
    planSurveyInvites.mockResolvedValue({
      ok: true,
      rows: [{ ...plannedRow, externalReference: null, expiresAt }],
    });

    expect(await checkWorkflowInvite(request)).toMatchObject({
      existingInviteId: null,
      contactId: "contact_new",
      expiresAt,
    });
    expect(getSurveyInviteByExternalReference).not.toHaveBeenCalled();
  });

  test("reads no email for an invite without a contact, and none for a contact without one", async () => {
    planSurveyInvites.mockResolvedValue({ ok: true, rows: [{ ...plannedRow, contactId: null }] });
    getSurveyInviteByExternalReference.mockResolvedValue(null);
    expect(await checkWorkflowInvite(request)).toMatchObject({ contactId: null, contactEmail: null });
    expect(findContactEmail).not.toHaveBeenCalled();

    planSurveyInvites.mockResolvedValue({ ok: true, rows: [plannedRow] });
    findContactEmail.mockResolvedValue(null);
    expect(await checkWorkflowInvite(request)).toMatchObject({
      contactId: "contact_new",
      contactEmail: null,
    });
  });
});
