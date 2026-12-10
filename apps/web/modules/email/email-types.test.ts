import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResolvedEmailStyle } from "@formbricks/email";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { applyEmailRateLimits } from "@/modules/email/lib/email-rate-limits";
import { sendFollowUpEmail } from "@/modules/survey/follow-ups/lib/email";
import {
  sendAccountDeletedEmail,
  sendAttachmentExportFailedEmail,
  sendAttachmentExportReadyEmail,
  sendDeleteAccountConfirmationEmail,
  sendEmailCustomizationPreviewEmail,
  sendEmbedSurveyPreviewEmail,
  sendInviteAcceptedEmail,
  sendInviteMemberEmail,
  sendLinkSurveyToVerifiedEmail,
  sendMemberRetentionNoticeEmail,
  sendPasswordResetLinkEmail,
  sendPasswordResetNotifyEmail,
  sendResponseFinishedEmail,
  sendSsoSignInHintEmail,
  sendSurveyRetentionNoticeEmail,
  sendVerificationEmail,
  sendVerificationLinkEmail,
  sendVerificationNewEmail,
} from "./index";
import {
  sendSsoIdentityLinkedEmail,
  sendSsoRecoveryFactorsRemovedEmail,
  sendTwoFactorChangedEmail,
} from "./lib/account-security-emails";

const emailStyle: TResolvedEmailStyle = {
  brandColor: "#cc0000",
  brandTextColor: "#ffffff",
  cardBackgroundColor: "#ffffff",
  cardTextColor: "#111111",
  canvasBackgroundColor: "#e2e8f0",
  canvasTextColor: "#333333",
  logoUrl: null,
  footerHtml: null,
  fontFamily: "Arial, Helvetica, sans-serif",
  showFormbricksBranding: true,
};

const { sendEmail, constants } = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  constants: { passwordResetDisabled: false },
}));
vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail }));
// The real limits module, with the limiter off: it still checks each sender passed the context its type
// needs, without touching Redis.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  RATE_LIMITING_DISABLED: true,
  get PASSWORD_RESET_DISABLED() {
    return constants.passwordResetDisabled;
  },
}));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: async () => (key: string) => key }));
vi.mock("@/lib/jwt", () => ({
  createToken: () => "token",
  createEmailToken: () => "token",
  createEmailChangeToken: () => "token",
  createInviteToken: () => "token",
  createTokenForLinkSurvey: () => "token",
}));
vi.mock("@/lib/organization/service", () => ({ getOrganizationByWorkspaceId: async () => ({ id: "org" }) }));
vi.mock("@/lib/responses", () => ({ getElementResponseMapping: () => [] }));
vi.mock("@/modules/brand-kits/lib/team-email-logo", () => ({
  getTeamEmailLogo: async () => ({ logoUrl: undefined, hideLogo: false }),
}));
vi.mock("@/modules/email/lib/survey-response-email", () => ({
  buildSurveyResponseEmailHtml: async () => "<p>Body</p>",
}));
vi.mock("@formbricks/email", () => ({
  renderAccountDeletedEmail: async () => "html",
  renderAccountDeletionEmail: async () => "html",
  renderAttachmentExportFailedEmail: async () => "html",
  renderAttachmentExportReadyEmail: async () => "html",
  renderEmailCustomizationPreviewEmail: async () => "html",
  renderEmbedSurveyPreviewEmail: async () => "html",
  renderForgotPasswordEmail: async () => "html",
  renderInviteAcceptedEmail: vi.fn(async () => "html"),
  renderInviteEmail: async () => "html",
  renderLinkSurveyEmail: async () => "html",
  renderNewEmailVerification: async () => "html",
  renderPasswordResetNotifyEmail: async () => "html",
  renderResponseFinishedEmail: async () => "html",
  renderSsoRecoveryFactorsRemovedEmail: vi.fn(async () => "html"),
  renderSsoSignInHintEmail: async () => "html",
  renderSsoIdentityLinkedEmail: async () => "html",
  renderSsoRecoveryEmail: async () => "html",
  renderTwoFactorChangedEmail: vi.fn(async () => "html"),
  renderSurveyRetentionNoticeEmail: async () => "html",
  renderMemberRetentionNoticeEmail: async () => "html",
  renderVerificationEmail: async () => "html",
}));

const email = "recipient@example.com";
const locale = "en-US";
const link = "https://example.com/verify";
const survey = {
  id: "survey",
  name: "Survey",
  variables: [],
  hiddenFields: {},
  embeddedFields: [],
} as unknown as TSurvey;
const response = { id: "response", data: {} } as unknown as TResponse;

const senders: [string, () => Promise<unknown>][] = [
  ["invite", () => sendInviteMemberEmail("invite", email, "Inviter", "Invitee", "organization")],
  [
    "invite_accepted",
    () => sendInviteAcceptedEmail("Inviter", "Invitee", email, locale, undefined, "organization"),
  ],
  ["email_change_verification", () => sendVerificationNewEmail("user", email, locale)],
  ["email_verification", () => sendVerificationLinkEmail({ email, locale, verifyLink: link })],
  [
    "password_reset",
    () => sendPasswordResetLinkEmail({ email, locale, verifyLink: link, linkValidityInMinutes: 30 }),
  ],
  [
    "account_deletion",
    () => sendDeleteAccountConfirmationEmail({ email, locale, deleteLink: link, linkValidityInMinutes: 30 }),
  ],
  ["password_reset_notification", () => sendPasswordResetNotifyEmail({ email, locale })],
  ["account_deletion_notification", () => sendAccountDeletedEmail({ email, locale })],
  [
    "sso_recovery_notification",
    () =>
      sendSsoRecoveryFactorsRemovedEmail({
        email,
        locale,
        passwordRemoved: true,
        twoFactorRemoved: false,
        apiKeysRemoved: false,
      }),
  ],
  ["sso_sign_in_hint", () => sendSsoSignInHintEmail({ email, locale, providerNames: ["Microsoft"] })],
  ["sso_identity_linked", () => sendSsoIdentityLinkedEmail({ email, locale, providerName: "Microsoft" })],
  [
    "two_factor_enabled",
    () =>
      sendTwoFactorChangedEmail({
        userId: "user",
        email,
        locale,
        change: "enabled",
        otherSessionsSignedOut: true,
      }),
  ],
  [
    "two_factor_disabled",
    () =>
      sendTwoFactorChangedEmail({
        userId: "user",
        email,
        locale,
        change: "disabled",
        otherSessionsSignedOut: true,
      }),
  ],
  [
    "data_retention_notice",
    () =>
      sendSurveyRetentionNoticeEmail({
        email,
        locale,
        organizationId: "organization",
        organizationName: "Acme",
        archivedSurveys: [],
        responseDeletions: [{ name: "Survey", url: link, count: "3", deleteDate: "Dec 7, 2026" }],
      }),
  ],
  [
    "data_retention_notice",
    () =>
      sendMemberRetentionNoticeEmail({
        email,
        locale,
        organizationId: "organization",
        organizationName: "Acme",
        deactivateDate: "Dec 7, 2026",
      }),
  ],
  [
    "attachment_export",
    () =>
      sendAttachmentExportReadyEmail({
        email,
        locale,
        userId: "user",
        organizationId: "organization",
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
    "attachment_export",
    () =>
      sendAttachmentExportFailedEmail({
        email,
        locale,
        userId: "user",
        organizationId: "organization",
        workspaceId: "workspace",
        surveyId: "survey",
        surveyName: "Survey",
        reason: "other",
        maxFiles: "5,000",
      }),
  ],
  ["response_notification", () => sendResponseFinishedEmail(email, locale, "workspace", survey, response, 1)],
  [
    "survey_preview",
    () =>
      sendEmbedSurveyPreviewEmail({
        to: email,
        innerHtml: "html",
        workspaceId: "workspace",
        locale,
        actorUserId: "user",
        organizationId: "organization",
      }),
  ],
  ["customization_preview", () => sendEmailCustomizationPreviewEmail(email, "User", locale, "user")],
  [
    "verified_survey_link",
    () =>
      sendLinkSurveyToVerifiedEmail(
        { email, locale, surveyId: "survey", surveyName: "Survey", look: { emailStyle } },
        { organizationId: "organization", actorUserId: "creator", externalRecipient: true }
      ),
  ],
];

describe("email source attribution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendEmail.mockResolvedValue(true);
  });

  test.each(senders)("classifies %s at the sending boundary", async (emailType, send) => {
    await send();
    expect(sendEmail).toHaveBeenCalledOnce();
    const trigger = [
      "email_change_verification",
      "survey_preview",
      "customization_preview",
      "attachment_export",
      "two_factor_enabled",
      "two_factor_disabled",
    ].includes(emailType)
      ? "user"
      : emailType === "response_notification"
        ? "response"
        : "system";
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ emailType, to: email, auditContext: expect.objectContaining({ trigger }) })
    );
  });

  test.each([
    ["invite", { organizationId: "organization", inviteId: "invite" }],
    ["email_change_verification", { actorUserId: "user" }],
    ["data_retention_notice", { organizationId: "organization" }],
    ["response_notification", { organizationId: "org", surveyId: "survey", responseId: "response" }],
    ["customization_preview", { actorUserId: "user" }],
    ["verified_survey_link", { surveyId: "survey", organizationId: "organization" }],
    ["attachment_export", { actorUserId: "user", organizationId: "organization", surveyId: "survey" }],
  ] as const)("preserves %s source identifiers", async (emailType, expectedContext) => {
    const [, send] = senders.find(([type]) => type === emailType)!;
    await send();
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ emailType, auditContext: expect.objectContaining(expectedContext) })
    );
  });

  test("keeps the survey preview actor and tenant identifiers at the audit boundary", async () => {
    await sendEmbedSurveyPreviewEmail({
      to: email,
      innerHtml: "html",
      workspaceId: "workspace",
      locale,
      actorUserId: "user",
      surveyId: "survey",
      organizationId: "organization",
    });

    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        emailType: "survey_preview",
        auditContext: {
          trigger: "user",
          actorUserId: "user",
          surveyId: "survey",
          organizationId: "organization",
        },
      })
    );
  });

  // A sender that drops its organization or actor would skip the limits that matter most (ENG-3823).
  test.each(senders)("passes the context %s's rate limits need", async (_emailType, send) => {
    await send();
    const [{ emailType, to, rateLimit }] = sendEmail.mock.calls[0];
    await expect(applyEmailRateLimits(emailType, to, rateLimit)).resolves.toBeUndefined();
  });

  test.each([
    ["invite", { organizationId: "organization" }],
    ["response_notification", { organizationId: "org" }],
    ["survey_preview", { actorUserId: "user" }],
    ["customization_preview", { actorUserId: "user" }],
    [
      "verified_survey_link",
      { organizationId: "organization", actorUserId: "creator", externalRecipient: true },
    ],
  ] as const)("rate-limits %s by who it is sent for", async (emailType, rateLimit) => {
    const [, send] = senders.find(([type]) => type === emailType)!;
    await send();
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ emailType, rateLimit }));
  });

  test("shows only bounded, link-free names in the invite-accepted email", async () => {
    const { renderInviteAcceptedEmail } = await import("@formbricks/email");
    await sendInviteAcceptedEmail(
      "Inviter https://spam.example",
      "Win at spam.example",
      email,
      locale,
      undefined,
      "organization"
    );
    expect(renderInviteAcceptedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ inviterName: "Inviter", inviteeName: "Win at" })
    );
  });

  test("links the factors-removed email to the profile page, where both factors are re-enrolled", async () => {
    const { renderSsoRecoveryFactorsRemovedEmail } = await import("@formbricks/email");
    const { WEBAPP_URL } = await import("@/lib/constants");
    await sendSsoRecoveryFactorsRemovedEmail({
      email,
      locale,
      passwordRemoved: true,
      twoFactorRemoved: true,
      apiKeysRemoved: false,
    });
    expect(renderSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ securitySettingsLink: `${WEBAPP_URL}/account/settings/profile` })
    );
  });

  test.each([
    [false, `/auth/forgot-password`],
    [true, undefined],
  ])(
    "with PASSWORD_RESET_DISABLED %s, links the 2FA-changed email's reset to %s",
    async (passwordResetDisabled, resetPath) => {
      const { renderTwoFactorChangedEmail } = await import("@formbricks/email");
      const { WEBAPP_URL } = await import("@/lib/constants");
      constants.passwordResetDisabled = passwordResetDisabled;
      try {
        await sendTwoFactorChangedEmail({
          userId: "user",
          email,
          locale,
          change: "disabled",
          otherSessionsSignedOut: true,
        });
      } finally {
        constants.passwordResetDisabled = false;
      }
      expect(renderTwoFactorChangedEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          passwordResetLink: resetPath === undefined ? undefined : `${WEBAPP_URL}${resetPath}`,
        })
      );
    }
  );

  test.each([
    ["email_verification", "email_verification"],
    ["sso_recovery", "sso_recovery_verification"],
  ] as const)("distinguishes the %s verification purpose", async (purpose, emailType) => {
    await sendVerificationEmail(
      purpose === "sso_recovery"
        ? { id: "user", email, locale, purpose, ssoRecoveryProviderName: "Google" }
        : { id: "user", email, locale, purpose }
    );
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ emailType }));
  });

  test("classifies legacy survey follow-ups separately from workflow emails", async () => {
    await sendFollowUpEmail({
      followUp: { action: { properties: { subject: "Follow up", body: "Body" } } } as Parameters<
        typeof sendFollowUpEmail
      >[0]["followUp"],
      to: email,
      replyTo: [],
      survey,
      response,
      attachResponseData: false,
      look: { emailStyle },
      rateLimit: { organizationId: "organization", actorUserId: "owner", externalRecipient: true },
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        emailType: "survey_follow_up",
        auditContext: expect.objectContaining({
          trigger: "response",
          surveyId: "survey",
          responseId: "response",
        }),
      })
    );
  });
});
