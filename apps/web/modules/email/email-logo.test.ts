import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  sendAttachmentExportFailedEmail,
  sendAttachmentExportReadyEmail,
  sendEmbedSurveyPreviewEmail,
  sendInviteAcceptedEmail,
  sendInviteMemberEmail,
  sendMemberRetentionNoticeEmail,
  sendResponseFinishedEmail,
  sendSurveyRetentionNoticeEmail,
} from "./index";

// Renders each sender's real email and reads the HTML handed to the transport, so a kit's logo that gets
// in anywhere between the sender and the shared template shows up in the output.
const mocks = vi.hoisted(() => ({
  sendEmail: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));
vi.mock("@/lib/jwt", () => ({ createInviteToken: () => "token" }));
vi.mock("@/lib/responses", () => ({ getElementResponseMapping: () => [] }));
// An organization that has a default kit with an email logo: team emails must not show it.
vi.mock("@/lib/organization/service", () => ({
  getOrganization: () =>
    Promise.resolve({
      id: "org",
      name: "Northwind",
      defaultBrandKitId: "kit",
      whitelabel: { logoUrl: "https://cdn.example.com/org-logo.png" },
    }),
}));

const sentHtml = (): string => {
  const [args] = mocks.sendEmail.mock.calls.at(-1) as unknown as [{ html: string }];
  return args.html;
};

// Logo images are the only `<img>` the email chrome renders here, so their sources are the logo.
const imageSources = (): string[] =>
  [...sentHtml().matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map(([, src]) => src);

const survey = {
  id: "survey",
  name: "Survey",
  variables: [],
  hiddenFields: {},
  embeddedFields: [],
} as unknown as TSurvey;
const response = { id: "response", data: {}, variables: {}, contactAttributes: {} } as unknown as TResponse;

/** Every team email (GLOSSARY.md). */
const teamSenders: [string, () => Promise<unknown>][] = [
  [
    "sendInviteMemberEmail",
    () => sendInviteMemberEmail("invite", "ada@example.com", "Inviter", "Invitee", "org"),
  ],
  [
    "sendInviteAcceptedEmail",
    () => sendInviteAcceptedEmail("Inviter", "Invitee", "ada@example.com", "en-US", "user", "org"),
  ],
  [
    "sendAttachmentExportReadyEmail",
    () =>
      sendAttachmentExportReadyEmail({
        email: "ada@example.com",
        locale: "en-US",
        userId: "user",
        organizationId: "org",
        surveyId: "survey",
        surveyName: "Survey",
        attachmentExportId: "export",
        archiveSize: "5.7 GB",
        fileCount: "12",
        includedFileCount: "12",
        sizeLimit: "5 GB",
        retentionMonths: "3",
        expiryDate: "Feb 3, 2027",
        truncated: false,
      }),
  ],
  [
    "sendAttachmentExportFailedEmail",
    () =>
      sendAttachmentExportFailedEmail({
        email: "ada@example.com",
        locale: "en-US",
        userId: "user",
        organizationId: "org",
        workspaceId: "workspace",
        surveyId: "survey",
        surveyName: "Survey",
        reason: "other",
        maxFiles: "5,000",
      }),
  ],
  [
    "sendSurveyRetentionNoticeEmail",
    () =>
      sendSurveyRetentionNoticeEmail({
        email: "ada@example.com",
        locale: "en-US",
        organizationId: "org",
        organizationName: "Acme",
        archivedSurveys: [],
        responseDeletions: [
          { name: "Survey", url: "https://example.com", count: "3", deleteDate: "Dec 7, 2026" },
        ],
      }),
  ],
  [
    "sendMemberRetentionNoticeEmail",
    () =>
      sendMemberRetentionNoticeEmail({
        email: "ada@example.com",
        locale: "en-US",
        organizationName: "Acme",
        deactivateDate: "Dec 7, 2026",
      }),
  ],
  [
    "sendEmbedSurveyPreviewEmail",
    () =>
      sendEmbedSurveyPreviewEmail({
        to: "ada@example.com",
        innerHtml: "<p>Survey</p>",
        workspaceId: "workspace",
        locale: "en-US",
        actorUserId: "user",
        organizationId: "org",
      }),
  ],
  [
    "sendResponseFinishedEmail",
    () =>
      sendResponseFinishedEmail(
        { email: "ada@example.com", locale: "en-US" },
        "workspace",
        "org",
        survey,
        response,
        1
      ),
  ],
];

describe.each(teamSenders)("%s look", (_name, send) => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("shows the Formbricks logo and nothing of the organization's", async () => {
    await send();

    expect(imageSources()).toEqual([expect.stringContaining("logo-transparent.png")]);
  });

  test("keeps the Formbricks line", async () => {
    await send();

    expect(sentHtml()).toContain("emails.email_template_text_1");
  });
});
