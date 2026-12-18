import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TTeamEmailLogo } from "@/modules/brand-kits/lib/team-email-logo";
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

// Renders each sender's real email and reads the HTML handed to the transport, so a logo that stops
// anywhere between the sender and the shared template shows up in the output.
const mocks = vi.hoisted(() => ({
  sendEmail: vi.fn(() => Promise.resolve(true)),
  getTeamEmailLogo: vi.fn(),
}));

vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));
vi.mock("@/lib/jwt", () => ({ createInviteToken: () => "token" }));
vi.mock("@/lib/responses", () => ({ getElementResponseMapping: () => [] }));
vi.mock("@/modules/brand-kits/lib/team-email-logo", () => ({ getTeamEmailLogo: mocks.getTeamEmailLogo }));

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

/** Every team email, each with the organization whose default kit gives its logo. */
const teamSenders: [string, string, () => Promise<unknown>][] = [
  [
    "sendInviteMemberEmail",
    "org",
    () => sendInviteMemberEmail("invite", "ada@example.com", "Inviter", "Invitee", "org"),
  ],
  [
    "sendInviteAcceptedEmail",
    "org",
    () => sendInviteAcceptedEmail("Inviter", "Invitee", "ada@example.com", "en-US", "user", "org"),
  ],
  [
    "sendAttachmentExportReadyEmail",
    "org",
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
    "org",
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
    "org",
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
    "org",
    () =>
      sendMemberRetentionNoticeEmail({
        email: "ada@example.com",
        locale: "en-US",
        organizationId: "org",
        organizationName: "Acme",
        deactivateDate: "Dec 7, 2026",
      }),
  ],
  [
    "sendEmbedSurveyPreviewEmail",
    "org",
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
];

describe.each(teamSenders)("%s logo (ENG-7916)", (_name, organizationId, send) => {
  const givenLogo = (logo: TTeamEmailLogo) => mocks.getTeamEmailLogo.mockResolvedValue(logo);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("shows the organization default kit's email logo", async () => {
    givenLogo({ logoUrl: "https://cdn.example.com/kit-email-logo.png", hideLogo: false });

    await send();

    expect(mocks.getTeamEmailLogo).toHaveBeenCalledWith(organizationId);
    expect(imageSources()).toEqual(["https://cdn.example.com/kit-email-logo.png"]);
  });

  test("shows no logo when the kit's email logo is none", async () => {
    givenLogo({ logoUrl: undefined, hideLogo: true });

    await send();

    expect(imageSources()).toEqual([]);
  });

  test("shows the Formbricks logo when the kit gives none", async () => {
    givenLogo({ logoUrl: undefined, hideLogo: false });

    await send();

    expect(imageSources()).toEqual([expect.stringContaining("logo-transparent.png")]);
  });

  test("keeps the Formbricks line under any logo", async () => {
    givenLogo({ logoUrl: "https://cdn.example.com/kit-email-logo.png", hideLogo: false });

    await send();

    expect(sentHtml()).toContain("emails.email_template_text_1");
  });
});

// The response alert takes the logo the pipeline resolved once per response (ENG-7964) rather than
// looking it up itself, so it is checked with the logo handed in.
describe("sendResponseFinishedEmail logo (ENG-7964)", () => {
  const sendWith = (logo: TTeamEmailLogo) =>
    sendResponseFinishedEmail(
      { email: "ada@example.com", locale: "en-US" },
      "workspace",
      { id: "org", logo },
      survey,
      response,
      1
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("shows the logo it is given and looks none up", async () => {
    await sendWith({ logoUrl: "https://cdn.example.com/kit-email-logo.png", hideLogo: false });

    expect(mocks.getTeamEmailLogo).not.toHaveBeenCalled();
    expect(imageSources()).toEqual(["https://cdn.example.com/kit-email-logo.png"]);
    expect(sentHtml()).toContain("emails.email_template_text_1");
  });

  test("shows no logo when the kit's email logo is none", async () => {
    await sendWith({ logoUrl: undefined, hideLogo: true });

    expect(imageSources()).toEqual([]);
  });

  test("shows the Formbricks logo when the kit gives none", async () => {
    await sendWith({ logoUrl: undefined, hideLogo: false });

    expect(imageSources()).toEqual([expect.stringContaining("logo-transparent.png")]);
  });
});
