import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { sendResponseFinishedEmail } from "./index";

const mocks = vi.hoisted(() => ({
  sendEmail: vi.fn(async () => true),
  getOrganizationByWorkspaceId: vi.fn(async () => ({ id: "org-looked-up", memberships: [] })),
  getTeamEmailLogo: vi.fn(async () => ({ logoUrl: undefined, hideLogo: false })),
  renderResponseFinishedEmail: vi.fn(async () => "html"),
}));

vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: async () => (key: string) => key }));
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

  // ENG-7964: the response pipeline calls this once per alert recipient. The organization the job
  // already loaded is passed in, so no recipient re-reads it (with every membership row).
  test("uses the organization it is given and reads none per recipient", async () => {
    await sendResponseFinishedEmail(
      "ada@example.com",
      "en-US",
      "workspace",
      "org-of-job",
      survey,
      response,
      3
    );

    expect(mocks.getOrganizationByWorkspaceId).not.toHaveBeenCalled();
    expect(mocks.getTeamEmailLogo).toHaveBeenCalledWith("org-of-job");
    expect(mocks.renderResponseFinishedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        organization: { id: "org-of-job" },
        workspaceId: "workspace",
        responseCount: 3,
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
});
