import {
  type TAttachmentExportFailureReason,
  type TResolvedEmailStyle,
  type TRetentionNoticeArchivedSurvey,
  type TRetentionNoticeResponseDeletion,
  renderAccountDeletedEmail,
  renderAccountDeletionEmail,
  renderAttachmentExportFailedEmail,
  renderAttachmentExportReadyEmail,
  renderEmbedSurveyPreviewEmail,
  renderForgotPasswordEmail,
  renderInviteAcceptedEmail,
  renderInviteEmail,
  renderLinkSurveyEmail,
  renderMemberRetentionNoticeEmail,
  renderNewEmailVerification,
  renderPasswordResetNotifyEmail,
  renderResponseFinishedEmail,
  renderSsoSignInHintEmail,
  renderSurveyRetentionNoticeEmail,
  renderVerificationEmail,
} from "@formbricks/email";
import { logger } from "@formbricks/logger";
import type { TLinkSurveyEmailData } from "@formbricks/types/email";
import type { TResponse } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { TUserEmail, TUserLocale } from "@formbricks/types/user";
import { MAIL_FROM, WEBAPP_URL } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import {
  createEmailChangeToken,
  createEmailToken,
  createInviteToken,
  createToken,
  createTokenForLinkSurvey,
} from "@/lib/jwt";
import { getOrganization } from "@/lib/organization/service";
import { TElementResponseMappingSurvey, getElementResponseMapping } from "@/lib/responses";
import { loggableError } from "@/lib/utils/loggable-error";
import { getTranslate } from "@/lingodotdev/server";
import { VERIFICATION_LINK_TTL_SECONDS, buildVerificationLinks } from "@/modules/auth/lib/verification-links";
import { sendSsoRecoveryEmail } from "@/modules/email/lib/account-security-emails";
import { toEmailDisplayText } from "@/modules/email/lib/email-display-text";
import type { TEmailRateLimitContext } from "@/modules/email/lib/email-rate-limits";
import { legalProps } from "@/modules/email/lib/legal-props";
import { type TPooledSmtpTransport, sendEmail } from "@/modules/email/lib/send-email";
import { buildVerifiedLinkSurveyUrl } from "@/modules/email/lib/verified-link-survey-url";
import { resolveStorageUrl } from "@/modules/storage/utils";

export { IS_SMTP_CONFIGURED } from "@/lib/constants";
export type { TAttachmentExportFailureReason };
export { sendEmail, withPooledSmtpTransport } from "@/modules/email/lib/send-email";

export type TResponseFinishedEmailSurvey = TElementResponseMappingSurvey &
  // `variables` / `hiddenFields` are the resolver's fallback; `embeddedFields` carries the joined
  // EmbeddedData rows the template resolves definitions through (ENG-1837).
  Pick<TSurvey, "id" | "name" | "variables" | "hiddenFields" | "embeddedFields">;

export const sendVerificationNewEmail = async (
  id: string,
  email: string,
  locale: TUserLocale
): Promise<boolean> => {
  try {
    const t = await getTranslate(locale);
    const token = await createEmailChangeToken(id, email);
    const verifyLink = `${WEBAPP_URL}/verify-email-change?token=${encodeURIComponent(token)}`;

    const html = await renderNewEmailVerification({ verifyLink, t, ...legalProps });

    return await sendEmail({
      emailType: "email_change_verification",
      auditContext: { trigger: "user", actorUserId: id },
      to: email,
      subject: t("emails.verification_new_email_subject"),
      html,
    });
  } catch (error) {
    logger.error({ err: loggableError(error) }, "Error in sendVerificationNewEmail");
    throw error;
  }
};

export const sendVerificationEmail = async (
  params: {
    id: string;
    email: TUserEmail;
    locale: TUserLocale;
    callbackUrl?: string;
    /**
     * Overridden only by an SSO-recovery resend, which has to mint a link no longer-lived than the intent
     * it points at — see `getSsoRecoveryPairedTtlSeconds`. Everything else gets the full window.
     */
    linkTtlSeconds?: number;
  } & (
    | { purpose?: "email_verification" }
    | {
        purpose: "sso_recovery";
        /** The recovery the link is for, signed into its token so it can't point at another (ENG-7310). */
        ssoRecoveryStateId?: string;
        /** The provider the recovery would link, as the login page names it, named in the mail (ENG-7420). */
        ssoRecoveryProviderName: string;
      }
  )
): Promise<boolean> => {
  const {
    id,
    email,
    locale,
    callbackUrl,
    purpose = "email_verification",
    linkTtlSeconds = VERIFICATION_LINK_TTL_SECONDS,
  } = params;
  // The narrowed params, so the type ties the recovery fields to the `sso_recovery` purpose.
  const ssoRecovery = params.purpose === "sso_recovery" ? params : undefined;
  try {
    const token = createToken(id, {
      expiresIn: linkTtlSeconds,
      purpose,
      ...(ssoRecovery?.ssoRecoveryStateId ? { ssoRecoveryStateId: ssoRecovery.ssoRecoveryStateId } : {}),
    });
    const { verifyLink, verificationRequestLink } = buildVerificationLinks({
      token,
      webAppUrl: WEBAPP_URL,
      callbackUrl,
      purpose,
      verificationRequestToken: createEmailToken(email),
    });

    if (ssoRecovery) {
      return await sendSsoRecoveryEmail({
        email,
        locale,
        recoveryLink: verifyLink,
        providerName: ssoRecovery.ssoRecoveryProviderName,
        linkTtlSeconds,
      });
    }

    const t = await getTranslate(locale);
    const html = await renderVerificationEmail({
      verificationRequestLink,
      verifyLink,
      t,
      ...legalProps,
    });

    return await sendEmail({
      emailType: "email_verification",
      auditContext: { trigger: "system" },
      to: email,
      subject: t("emails.verification_email_subject"),
      html,
    });
  } catch (error) {
    logger.error({ err: loggableError(error) }, "Error in sendVerificationEmail");
    throw error; // Re-throw the error to maintain the original behavior
  }
};

export const sendPasswordResetLinkEmail = async (user: {
  email: TUserEmail;
  locale: TUserLocale;
  verifyLink: string;
  linkValidityInMinutes: number;
}): Promise<boolean> => {
  const t = await getTranslate(user.locale);
  const html = await renderForgotPasswordEmail({
    verifyLink: user.verifyLink,
    linkValidityInMinutes: user.linkValidityInMinutes,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "password_reset",
    auditContext: { trigger: "system" },
    to: user.email,
    subject: t("emails.forgot_password_email_subject"),
    html,
  });
};

export const sendDeleteAccountConfirmationEmail = async (data: {
  actorUserId?: string;
  email: TUserEmail;
  locale: TUserLocale;
  deleteLink: string;
  linkValidityInMinutes: number;
}): Promise<boolean> => {
  const t = await getTranslate(data.locale);
  const html = await renderAccountDeletionEmail({
    deleteLink: data.deleteLink,
    linkValidityInMinutes: data.linkValidityInMinutes,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "account_deletion",
    auditContext: {
      trigger: data.actorUserId ? "user" : "system",
      actorUserId: data.actorUserId,
    },
    to: data.email,
    subject: t("emails.delete_account_email_subject"),
    html,
  });
};

export const sendVerificationLinkEmail = async (data: {
  email: TUserEmail;
  locale: TUserLocale;
  verifyLink: string;
}): Promise<boolean> => {
  const t = await getTranslate(data.locale);
  const html = await renderVerificationEmail({
    // Better Auth supplies a single verification link; the resend CTA reuses it. Wiring
    // verificationRequestLink to a dedicated Better Auth resend endpoint is a post-cutover
    // refinement tracked in the ENG-1054 runbook, not a blocker for this flow.
    verificationRequestLink: data.verifyLink,
    verifyLink: data.verifyLink,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "email_verification",
    auditContext: { trigger: "system" },
    to: data.email,
    subject: t("emails.verification_email_subject"),
    html,
  });
};

export const sendPasswordResetNotifyEmail = async (user: {
  email: string;
  locale: TUserLocale;
}): Promise<boolean> => {
  const t = await getTranslate(user.locale);
  const html = await renderPasswordResetNotifyEmail({ t, ...legalProps });
  return await sendEmail({
    emailType: "password_reset_notification",
    auditContext: { trigger: "system" },
    to: user.email,
    subject: t("emails.password_reset_notify_email_subject"),
    html,
  });
};

/**
 * Tell a user their account was deleted (ENG-862). Sent after the deletion has committed, so the address
 * comes from the deleted user and nobody can be signed in to receive anything else. Not to be confused with
 * `sendDeleteAccountConfirmationEmail`, the link an SSO user clicks to confirm the deletion.
 */
export const sendAccountDeletedEmail = async (user: {
  email: string;
  locale: TUserLocale;
}): Promise<boolean> => {
  const t = await getTranslate(user.locale);
  const html = await renderAccountDeletedEmail({ t, ...legalProps });
  return await sendEmail({
    emailType: "account_deletion_notification",
    auditContext: { trigger: "system" },
    to: user.email,
    subject: t("emails.account_deleted_email_subject"),
    html,
  });
};

/**
 * Tell a user who asked for a password reset that their account signs in with an identity provider instead
 * of a password (ENG-3262, ENG-2590). Goes only to the address on file, so naming the provider here
 * reveals nothing the forgot-password page does not — that page answers identically for every address.
 */
export const sendSsoSignInHintEmail = async ({
  email,
  locale,
  providerNames,
}: {
  email: string;
  locale: TUserLocale;
  providerNames: string[];
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderSsoSignInHintEmail({
    providerNames,
    loginLink: `${WEBAPP_URL}/auth/login`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "sso_sign_in_hint",
    auditContext: { trigger: "system" },
    to: email,
    subject: t("emails.sso_sign_in_hint_email_subject"),
    html,
  });
};

/**
 * The data retention notice (ENG-3612): what the organisation's policies will act on, for one person.
 * Dates and counts arrive formatted for the reader (their locale, the organisation's time zone). Returns
 * false when SMTP isn't configured; throws when sending fails, so the caller leaves the notice unsent.
 */
export const sendSurveyRetentionNoticeEmail = async ({
  email,
  locale,
  organizationId,
  organizationName,
  archivedSurveys,
  responseDeletions,
}: {
  email: string;
  locale: TUserLocale;
  organizationId: string;
  organizationName: string;
  archivedSurveys: TRetentionNoticeArchivedSurvey[];
  responseDeletions: TRetentionNoticeResponseDeletion[];
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderSurveyRetentionNoticeEmail({
    organizationName,
    archivedSurveys,
    responseDeletions,
    settingsLink: `${WEBAPP_URL}/organizations/${organizationId}/settings/data-retention/exemptions`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "data_retention_notice",
    auditContext: { trigger: "system", organizationId },
    to: email,
    subject: t("emails.retention_notice_email_subject", { organizationName }),
    html,
  });
};

/**
 * An attachment export finished building (ENG-6862). The link opens an app page that checks the reader is
 * the requester, then starts the download, so it outlives any presigned URL. Size and date arrive
 * formatted for the reader. Returns false when SMTP isn't configured; throws when sending fails.
 */
export const sendAttachmentExportReadyEmail = async ({
  email,
  locale,
  userId,
  organizationId,
  surveyId,
  surveyName,
  attachmentExportId,
  archiveSize,
  fileCount,
  includedFileCount,
  sizeLimit,
  retentionMonths,
  expiryDate,
  truncated,
}: {
  email: string;
  locale: TUserLocale;
  userId: string;
  organizationId: string;
  surveyId: string;
  surveyName: string;
  attachmentExportId: string;
  archiveSize: string;
  fileCount: string;
  includedFileCount: string;
  sizeLimit: string;
  retentionMonths: string;
  expiryDate: string;
  truncated: boolean;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderAttachmentExportReadyEmail({
    surveyName,
    archiveSize,
    fileCount,
    includedFileCount,
    sizeLimit,
    retentionMonths,
    expiryDate,
    truncated,
    downloadLink: `${WEBAPP_URL}/attachment-exports/${attachmentExportId}`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "attachment_export",
    auditContext: { trigger: "user", actorUserId: userId, organizationId, surveyId },
    to: email,
    subject: t("emails.attachment_export_ready_email_subject", { surveyName }),
    html,
  });
};

/**
 * An attachment export could not be built (ENG-6862); the link opens the survey's Responses page to
 * start again. Returns false when SMTP isn't configured; throws when sending fails.
 */
export const sendAttachmentExportFailedEmail = async ({
  email,
  locale,
  userId,
  organizationId,
  workspaceId,
  surveyId,
  surveyName,
  reason,
  maxFiles,
}: {
  email: string;
  locale: TUserLocale;
  userId: string;
  organizationId: string;
  workspaceId: string;
  surveyId: string;
  surveyName: string;
  reason: TAttachmentExportFailureReason;
  maxFiles: string;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderAttachmentExportFailedEmail({
    surveyName,
    reason,
    maxFiles,
    responsesLink: `${WEBAPP_URL}/workspaces/${workspaceId}/surveys/${surveyId}/responses`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "attachment_export",
    auditContext: { trigger: "user", actorUserId: userId, organizationId, surveyId },
    to: email,
    subject: t("emails.attachment_export_failed_email_subject", { surveyName }),
    html,
  });
};

/**
 * The members policy's notice (ENG-3612), to the member themself, in their locale. Returns false when
 * SMTP isn't configured; throws when sending fails, so the caller leaves the notice unsent.
 */
export const sendMemberRetentionNoticeEmail = async ({
  email,
  locale,
  organizationName,
  deactivateDate,
}: {
  email: string;
  locale: TUserLocale;
  /** The organization whose policy sends the notice. */
  organizationName: string;
  deactivateDate: string;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderMemberRetentionNoticeEmail({
    organizationName,
    deactivateDate,
    loginLink: `${WEBAPP_URL}/auth/login`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "data_retention_notice",
    auditContext: { trigger: "system" },
    to: email,
    subject: t("emails.member_retention_notice_email_subject", { organizationName }),
    html,
  });
};

/**
 * The organization's name for the invite emails, or "" when it has nothing displayable or could not be read:
 * the email then leaves it out, since an optional name must not hold back the invite. It catches every error,
 * timeouts included, because no retry owns these sends: rethrowing would lose the email, not repeat it.
 */
const getDisplayedOrganizationName = async (organizationId: string): Promise<string> => {
  try {
    const organization = await getOrganization(organizationId);
    return toEmailDisplayText(organization?.name ?? "", "");
  } catch (error) {
    logger.error(
      { err: loggableError(error), organizationId },
      "Could not read the organization's name for an invite email"
    );
    return "";
  }
};

export const sendInviteMemberEmail = async (
  inviteId: string,
  email: string,
  inviterName: string,
  inviteeName: string,
  organizationId: string,
  actorUserId?: string
): Promise<boolean> => {
  const token = createInviteToken(inviteId, email, {
    expiresIn: "7d",
  });
  const [t, organizationName] = await Promise.all([
    getTranslate(),
    getDisplayedOrganizationName(organizationId),
  ]);

  const verifyLink = `${WEBAPP_URL}/invite?token=${encodeURIComponent(token)}`;

  // Every name is text someone else chose, shown in a Formbricks-branded email.
  const displayedInviterName = toEmailDisplayText(inviterName, t("common.anonymous"));
  const html = await renderInviteEmail({
    inviteeName: toEmailDisplayText(inviteeName, ""),
    inviterName: displayedInviterName,
    organizationName,
    verifyLink,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "invite",
    auditContext: { trigger: actorUserId ? "user" : "system", actorUserId, organizationId, inviteId },
    to: email,
    subject: organizationName
      ? t("emails.invite_member_email_subject_with_organization", {
          inviterName: displayedInviterName,
          organizationName,
        })
      : t("emails.invite_member_email_subject"),
    html,
    rateLimit: { organizationId },
  });
};

export const sendInviteAcceptedEmail = async (
  inviterName: string,
  inviteeName: string,
  email: string,
  inviterLocale: TUserLocale | undefined,
  actorUserId: string | undefined,
  /** The organization the invite was for, named in the email. */
  organizationId: string
): Promise<void> => {
  const [t, organizationName] = await Promise.all([
    getTranslate(inviterLocale),
    getDisplayedOrganizationName(organizationId),
  ]);
  // Every name is text someone else chose, shown in a Formbricks-branded email.
  const displayedInviteeName = toEmailDisplayText(inviteeName, t("common.anonymous"));
  const html = await renderInviteAcceptedEmail({
    inviteeName: displayedInviteeName,
    inviterName: toEmailDisplayText(inviterName, ""),
    organizationName,
    t,
    ...legalProps,
  });
  await sendEmail({
    emailType: "invite_accepted",
    auditContext: { trigger: actorUserId ? "user" : "system", actorUserId, organizationId },
    to: email,
    subject: organizationName
      ? t("emails.invite_accepted_email_subject_with_organization", {
          inviteeName: displayedInviteeName,
          organizationName,
        })
      : t("emails.invite_accepted_email_subject"),
    html,
  });
};

export const sendResponseFinishedEmail = async (
  { email, locale }: { email: string; locale: TUserLocale },
  workspaceId: string,
  organizationId: string,
  survey: TResponseFinishedEmailSurvey,
  response: TResponse,
  responseCount: number,
  transport?: TPooledSmtpTransport
): Promise<void> => {
  const t = await getTranslate(locale);
  const personEmail = response.contactAttributes?.email;

  // Pre-process the element response mapping before passing to email
  const elements = getElementResponseMapping(survey, response);

  // Resolve relative storage URLs to absolute URLs for email rendering
  const elementsWithResolvedUrls = elements.map((element) => {
    if (
      (element.type === TSurveyElementTypeEnum.PictureSelection ||
        element.type === TSurveyElementTypeEnum.FileUpload) &&
      Array.isArray(element.response)
    ) {
      return {
        ...element,
        response: element.response.map((url) => resolveStorageUrl(url)),
      };
    }

    return element;
  });

  const html = await renderResponseFinishedEmail({
    survey,
    responseCount,
    response,
    WEBAPP_URL,
    workspaceId,
    organization: { id: organizationId },
    elements: elementsWithResolvedUrls,
    t,
    ...legalProps,
  });

  await sendEmail({
    emailType: "response_notification",
    auditContext: {
      trigger: "response",
      organizationId,
      surveyId: survey.id,
      responseId: response.id,
    },
    to: email,
    // Never put the respondent's email address in the subject — it's PII that ends up in
    // notification previews and mailbox lists; replying still reaches them via replyTo.
    subject: t("emails.response_finished_email_subject", {
      surveyName: survey.name,
    }),
    replyTo: personEmail?.toString() ?? MAIL_FROM,
    html,
    rateLimit: { organizationId },
    transport,
  });
};

export const sendEmbedSurveyPreviewEmail = async ({
  to,
  innerHtml,
  workspaceId,
  locale,
  actorUserId,
  surveyId,
  organizationId,
}: Readonly<{
  to: string;
  innerHtml: string;
  workspaceId: string;
  locale: TUserLocale;
  actorUserId: string;
  surveyId?: string;
  /**
   * The survey's organization. A team email (it goes to the requester, never to a respondent): its frame
   * keeps the Formbricks look; the survey card inside wears the survey's kit.
   */
  organizationId: string;
}>): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderEmbedSurveyPreviewEmail({
    html: innerHtml,
    workspaceId,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "survey_preview",
    auditContext: { trigger: "user", actorUserId, surveyId, organizationId },
    to,
    subject: t("emails.embed_survey_preview_email_subject"),
    html,
    rateLimit: { actorUserId },
  });
};

// The respondent's request plus what the server reads from the survey and its kit. Never built from client
// input: the endpoint behind the public verify-email screen sets both (ENG-4043).
export type TVerifiedLinkSurveyEmailData = TLinkSurveyEmailData & {
  /**
   * The Link the email was asked on: the emailed link opens it, and the verified email holds only there.
   * Without it, the Survey link.
   */
  link?: { distributionId: string; linkId: string };
  surveyName: string;
  /** The survey's kit email style (`getSurveyEmailStyle`): the verification email is a respondent email. */
  emailStyle: TResolvedEmailStyle;
};

export const sendLinkSurveyToVerifiedEmail = async (
  data: TVerifiedLinkSurveyEmailData,
  rateLimit: TEmailRateLimitContext
): Promise<boolean> => {
  const surveyId = data.surveyId;
  const email = data.email;
  // Whoever triggers this email picks its recipient, so the survey name is the one piece of the
  // survey owner's free text it carries. Empty when nothing displayable is left; the template then
  // leaves the line out.
  const surveyName = toEmailDisplayText(data.surveyName, "");
  const singleUseId = data.suId;
  const singleUseToken = data.suToken;
  const token = createTokenForLinkSurvey(surveyId, email, data.link?.distributionId);
  const t = await getTranslate(data.locale);
  const surveyLink = buildVerifiedLinkSurveyUrl({
    publicDomain: getPublicDomain(),
    linkId: data.link?.linkId ?? surveyId,
    token,
    singleUseId,
    singleUseToken,
    surveyLanguageCode: data.surveyLanguageCode,
  });

  const html = await renderLinkSurveyEmail({
    surveyName,
    surveyLink,
    // The style decides the logo (already an absolute URL) and leaves out the sign-off.
    logoUrl: "",
    emailStyle: data.emailStyle,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "verified_survey_link",
    auditContext: { trigger: "system", surveyId, organizationId: rateLimit.organizationId },
    to: data.email,
    subject: t("emails.verified_link_survey_email_subject"),
    html,
    rateLimit,
  });
};
