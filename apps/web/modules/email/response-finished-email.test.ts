import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { sendResponseFinishedEmail } from "./index";

const mocks = vi.hoisted(() => ({
  sendEmail: vi.fn(() => Promise.resolve(true)),
  getOrganizationByWorkspaceId: vi.fn(() => Promise.resolve({ id: "org-looked-up", memberships: [] })),
  getTeamEmailLogo: vi.fn(() => Promise.resolve({ logoUrl: undefined, hideLogo: false })),
  renderResponseFinishedEmail: vi.fn(() => Promise.resolve("html")),
}));

vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));
vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: mocks.getOrganizationByWorkspaceId,
}));
vi.mock("@/lib/responses", () => ({ getElementResponseMapping: () => [] }));
vi.mock("@/modules/brand-kits/lib/team-email-logo", () => ({ getTeamEmailLogo: mocks.getTeamEmailLogo }));
vi.mock("@formbricks/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@formbricks/email")>()),
  renderResponseFinishedEmail: mocks.renderResponseFinishedEmail,
}));

const survey = {
  id: "survey",
  name: "Survey",
  variables: [],
  hiddenFields: {},
  embeddedFields: [],
} as unknown as TSurvey;
const response = {
  id: "response",
  data: {},
  variables: {},
  contactAttributes: { email: "respondent@example.com" },
} as unknown as TResponse;

describe("sendResponseFinishedEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ENG-7964: the response pipeline calls this once per alert recipient. The organization and its email
  // logo are resolved once by the job and passed in, so no recipient re-reads them.
  test("uses the organization and logo it is given and reads neither per recipient", async () => {
    await sendResponseFinishedEmail(
      { email: "ada@example.com", locale: "en-US" },
      "workspace",
      { id: "org-of-job", logo: { logoUrl: "https://cdn.example.com/kit-logo.png", hideLogo: false } },
      survey,
      response,
      3
    );

    expect(mocks.getOrganizationByWorkspaceId).not.toHaveBeenCalled();
    expect(mocks.getTeamEmailLogo).not.toHaveBeenCalled();
    expect(mocks.renderResponseFinishedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        organization: { id: "org-of-job" },
        workspaceId: "workspace",
        responseCount: 3,
        logoUrl: "https://cdn.example.com/kit-logo.png",
        hideLogo: false,
      })
    );
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        emailType: "response_notification",
        auditContext: {
          trigger: "response",
          organizationId: "org-of-job",
          surveyId: "survey",
          responseId: "response",
        },
        rateLimit: { organizationId: "org-of-job" },
        replyTo: "respondent@example.com",
        to: "ada@example.com",
      })
    );
  });

  // ENG-7965: the job's pooled SMTP transport reaches sendEmail, so N alerts share its connections.
  test("sends through the pooled SMTP transport it is given", async () => {
    const transport = { pool: "smtp-pool" } as unknown as Parameters<typeof sendResponseFinishedEmail>[6];
    await sendResponseFinishedEmail(
      { email: "ada@example.com", locale: "en-US" },
      "workspace",
      { id: "org-of-job", logo: { logoUrl: undefined, hideLogo: false } },
      survey,
      response,
      3,
      transport
    );

    expect(mocks.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ transport }));
  });
});
