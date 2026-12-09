export { VerificationEmail } from "../emails/auth/verification-email";
export { ForgotPasswordEmail } from "../emails/auth/forgot-password-email";
export { DeleteAccountEmail } from "../emails/auth/delete-account-email";
export { NewEmailVerification } from "../emails/auth/new-email-verification";
export { PasswordResetNotifyEmail } from "../emails/auth/password-reset-notify-email";
export { AccountDeletedEmail } from "../emails/auth/account-deleted-email";
export { SsoRecoveryFactorsRemovedEmail } from "../emails/auth/sso-recovery-factors-removed-email";
export { SsoSignInHintEmail } from "../emails/auth/sso-sign-in-hint-email";
export { SsoRecoveryEmail } from "../emails/auth/sso-recovery-email";
export { SsoIdentityLinkedEmail } from "../emails/auth/sso-identity-linked-email";
export { TwoFactorChangedEmail, type TTwoFactorChange } from "../emails/auth/two-factor-changed-email";
export { MemberRetentionNoticeEmail } from "../emails/retention/member-retention-notice-email";
export {
  AttachmentExportFailedEmail,
  type TAttachmentExportFailureReason,
} from "../emails/survey/attachment-export-failed-email";
export { AttachmentExportReadyEmail } from "../emails/survey/attachment-export-ready-email";
export {
  SurveyRetentionNoticeEmail,
  type TRetentionNoticeArchivedSurvey,
  type TRetentionNoticeResponseDeletion,
} from "../emails/retention/survey-retention-notice-email";
export { InviteEmail } from "../emails/invite/invite-email";
export { InviteAcceptedEmail } from "../emails/invite/invite-accepted-email";
export { LinkSurveyEmail } from "../emails/survey/link-survey-email";
export { EmbedSurveyPreviewEmail } from "../emails/survey/embed-survey-preview-email";
export { ResponseFinishedEmail } from "../emails/survey/response-finished-email";
export { EmailCustomizationPreviewEmail } from "../emails/general/email-customization-preview-email";
export { FollowUpEmail } from "../emails/survey/follow-up-email";

export { EmailButton } from "./components/email-button";
export { EmailFooter } from "./components/email-footer";
export { EmailTemplate } from "./components/email-template";
export { ElementHeader } from "./components/email-element-header";

export {
  renderVerificationEmail,
  renderForgotPasswordEmail,
  renderAccountDeletionEmail,
  renderNewEmailVerification,
  renderPasswordResetNotifyEmail,
  renderAccountDeletedEmail,
  renderSsoRecoveryFactorsRemovedEmail,
  renderSsoSignInHintEmail,
  renderSsoRecoveryEmail,
  renderSsoIdentityLinkedEmail,
  renderTwoFactorChangedEmail,
  renderSurveyRetentionNoticeEmail,
  renderMemberRetentionNoticeEmail,
  renderAttachmentExportReadyEmail,
  renderAttachmentExportFailedEmail,
  renderInviteEmail,
  renderInviteAcceptedEmail,
  renderLinkSurveyEmail,
  renderEmbedSurveyPreviewEmail,
  renderResponseFinishedEmail,
  renderEmailCustomizationPreviewEmail,
  renderFollowUpEmail,
} from "./lib/render";

export {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Row,
  Section,
  Tailwind,
  Text,
  render,
} from "react-email";

export type { ProcessedHiddenField, ProcessedResponseElement, ProcessedVariable } from "./types/follow-up";
export type { TResolvedEmailStyle } from "./types/email-style";
