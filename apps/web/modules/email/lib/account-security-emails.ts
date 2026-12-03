import {
  renderSsoIdentityLinkedEmail,
  renderSsoRecoveryEmail,
  renderSsoRecoveryFactorsRemovedEmail,
  renderTwoFactorChangedEmail,
} from "@formbricks/email";
import { TUserEmail, TUserLocale } from "@formbricks/types/user";
import { PASSWORD_RESET_DISABLED, WEBAPP_URL } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { legalProps } from "@/modules/email/lib/legal-props";
import { sendEmail } from "@/modules/email/lib/send-email";

/** The profile page hosts the password form and the 2FA card; there is no separate security settings route. */
const SECURITY_SETTINGS_PATH = "/account/settings/profile";

/**
 * Send the SSO recovery link (ENG-7420). `sendVerificationEmail` mints the link and calls this for the
 * `sso_recovery` purpose. The mail names the provider, so someone who didn't start a sign-in knows what the
 * link would do, and states the link's real lifetime.
 */
export const sendSsoRecoveryEmail = async ({
  email,
  locale,
  recoveryLink,
  providerName,
  linkTtlSeconds,
}: {
  email: TUserEmail;
  locale: TUserLocale;
  recoveryLink: string;
  providerName: string;
  linkTtlSeconds: number;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderSsoRecoveryEmail({
    recoveryLink,
    providerName,
    // Rounded down, so the mail never promises time the link doesn't have: a resend's link can have 90
    // seconds left, which reads as 1 minute, or under a minute, which reads as "less than a minute".
    linkValidityInMinutes: Math.floor(linkTtlSeconds / 60),
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "sso_recovery_verification",
    auditContext: { trigger: "system" },
    to: email,
    subject: t("emails.sso_recovery_email_subject", { provider: providerName }),
    html,
  });
};

/**
 * Tell a user that an SSO recovery linked a provider to their account (ENG-7420). Sent after the link has
 * committed, only when the recovery removed none of the account's own credentials: that case sends
 * `sendSsoRecoveryFactorsRemovedEmail`, which already says a single sign-on sign-in happened.
 */
export const sendSsoIdentityLinkedEmail = async ({
  email,
  locale,
  providerName,
}: {
  email: string;
  locale: TUserLocale;
  providerName: string;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderSsoIdentityLinkedEmail({
    providerName,
    securitySettingsLink: `${WEBAPP_URL}${SECURITY_SETTINGS_PATH}`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "sso_identity_linked",
    auditContext: { trigger: "system" },
    to: email,
    subject: t("emails.sso_identity_linked_email_subject", { provider: providerName }),
    html,
  });
};

/**
 * Tell a user that two-factor authentication was turned on or off for their account (ENG-1825). Sent to the
 * account's own address after the change has committed; the caller logs a failure and never fails the
 * change because of it. With password reset turned off the forgot-password page sends nothing, so the mail
 * leaves out its link and points a reader who didn't make the change to their administrator.
 */
export const sendTwoFactorChangedEmail = async ({
  userId,
  email,
  locale,
  change,
  otherSessionsSignedOut,
}: {
  userId: string;
  email: string;
  locale: TUserLocale;
  change: "enabled" | "disabled";
  /** Whether the change's sweep signed the other sessions out; the mail claims it only then. */
  otherSessionsSignedOut: boolean;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderTwoFactorChangedEmail({
    change,
    securitySettingsLink: `${WEBAPP_URL}${SECURITY_SETTINGS_PATH}`,
    passwordResetLink: PASSWORD_RESET_DISABLED ? undefined : `${WEBAPP_URL}/auth/forgot-password`,
    otherSessionsSignedOut,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: change === "enabled" ? "two_factor_enabled" : "two_factor_disabled",
    auditContext: { trigger: "user", actorUserId: userId },
    to: email,
    subject:
      change === "enabled"
        ? t("emails.two_factor_enabled_email_subject")
        : t("emails.two_factor_disabled_email_subject"),
    html,
  });
};

/**
 * Tell a user that SSO recovery removed the local sign-in factors from their account (ENG-2633).
 *
 * Recovery strips the password and any second factor from an account whose address was never proven,
 * because marking it verified would otherwise leave an attacker who registered on someone else's
 * address holding a live credential. No signal separates that attacker from an owner who simply never
 * clicked a verification link, so the strip is unconditional and this mail is what keeps the
 * legitimate case from being a silent downgrade: it names what went and links to re-enrolment.
 */
export const sendSsoRecoveryFactorsRemovedEmail = async ({
  email,
  locale,
  passwordRemoved,
  twoFactorRemoved,
  apiKeysRemoved,
}: {
  email: string;
  locale: TUserLocale;
  passwordRemoved: boolean;
  twoFactorRemoved: boolean;
  /** Keys the account had created were deleted with the strip (ENG-2634). */
  apiKeysRemoved: boolean;
}): Promise<boolean> => {
  const t = await getTranslate(locale);
  const html = await renderSsoRecoveryFactorsRemovedEmail({
    passwordRemoved,
    twoFactorRemoved,
    apiKeysRemoved,
    // Where both factors this mail can name are re-enrolled.
    securitySettingsLink: `${WEBAPP_URL}${SECURITY_SETTINGS_PATH}`,
    t,
    ...legalProps,
  });
  return await sendEmail({
    emailType: "sso_recovery_notification",
    auditContext: { trigger: "system" },
    to: email,
    subject: t("emails.sso_recovery_factors_removed_email_subject"),
    html,
  });
};
