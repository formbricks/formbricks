// Mock translation function for React Email preview server
// Returns English strings extracted from apps/web/locales/en-US.json

type TranslationKey = string;
type TranslationValue = string;

const translations: Record<TranslationKey, TranslationValue> = {
  "common.continue": "Continue",
  "common.powered_by_formbricks": "Powered by Formbricks",
  "emails.accept": "Accept",
  "emails.account_deleted_email_did_not_request":
    "If you did not delete your account, please contact support immediately.",
  "emails.account_deleted_email_heading": "Your account has been deleted",
  "emails.account_deleted_email_subject": "Your Formbricks account has been deleted",
  "emails.account_deleted_email_text": "Your Formbricks account has been permanently removed.",
  "emails.attachment_export_failed_email_heading": "We couldn't prepare your attachments",
  "emails.attachment_export_failed_email_open_responses": "Open responses",
  "emails.attachment_export_failed_email_reason_build_timeout":
    "It took longer to build than one export is allowed. Narrow the response filter so it includes fewer files, then start it again.",
  "emails.attachment_export_failed_email_reason_no_attachments":
    "The responses it covered no longer hold any files, so there was nothing to export.",
  "emails.attachment_export_failed_email_reason_other":
    "Something went wrong while preparing it. Start it again from the survey's Responses page.",
  "emails.attachment_export_failed_email_reason_too_many_files":
    "It covers more than {maxFiles} files, the most one export can hold. Narrow the response filter on the survey's Responses page, then start it again.",
  "emails.attachment_export_failed_email_subject": "Your attachments export from {surveyName} failed",
  "emails.attachment_export_failed_email_text": "The attachments export from {surveyName} didn't finish.",
  "emails.attachment_export_ready_email_download": "Download attachments",
  "emails.attachment_export_ready_email_expiry":
    "This link works for {months} months, until {date}. After that the export is deleted, and you can start a new one from the survey's Responses page.",
  "emails.attachment_export_ready_email_files": "Files: {includedFileCount} of {fileCount}",
  "emails.attachment_export_ready_email_heading": "Your attachments are ready",
  "emails.attachment_export_ready_email_size": "Size: {size}",
  "emails.attachment_export_ready_email_subject": "Your attachments from {surveyName} are ready to download",
  "emails.attachment_export_ready_email_text":
    "The attachments export from {surveyName} is ready to download.",
  "emails.attachment_export_ready_email_truncated":
    "Some files were left out because the export reached its {sizeLimit} limit. manifest.csv in the archive lists every file and marks the ones left out. To get those, start a new export with a narrower response filter.",
  "emails.click_or_drag_to_upload_files": "Click or drag to upload files.",
  "emails.click_to_sign": "Click to sign.",
  "emails.delete_account_email_confirm_deletion": "Confirm account deletion",
  "emails.delete_account_email_did_not_request":
    "If you did not request this, please ignore this email and your account will remain active.",
  "emails.delete_account_email_heading": "Confirm your account deletion",
  "emails.delete_account_email_link_valid_for_minutes": "The link is valid for {minutes} minutes.",
  "emails.delete_account_email_subject": "Confirm your Formbricks account deletion",
  "emails.delete_account_email_text":
    "You have requested to delete your Formbricks account. To confirm, please click the button below:",
  "emails.delete_account_email_warning":
    "This will permanently delete your account and all associated data. This action cannot be undone.",
  "emails.email_footer_text_1": "Have a great day!",
  "emails.email_footer_text_2": "The Formbricks Team",
  "emails.email_template_text_1": "This email was sent via Formbricks.",
  "emails.embed_survey_preview_email_didnt_request": "Didn't request this?",
  "emails.embed_survey_preview_email_workspace_id": "Workspace ID",
  "emails.embed_survey_preview_email_fight_spam":
    "Help us fight spam and forward this mail to hola@formbricks.com",
  "emails.embed_survey_preview_email_heading": "Preview Email Embed",
  "emails.embed_survey_preview_email_subject": "Formbricks Email Survey Preview",
  "emails.embed_survey_preview_email_text": "This is how the code snippet looks embedded into an email:",
  "emails.forgot_password_email_change_password": "Change password",
  "emails.forgot_password_email_did_not_request": "If you didn't request this, please ignore this email.",
  "emails.forgot_password_email_heading": "Change password",
  "emails.forgot_password_email_link_valid_for_minutes": "The link is valid for {minutes} minutes.",
  "emails.forgot_password_email_subject": "Reset your Formbricks password",
  "emails.forgot_password_email_text":
    "You have requested a link to change your password. You can do this by clicking the link below:",
  "emails.hidden_field": "Hidden field",
  "emails.imprint": "Imprint",
  "emails.invite_accepted_email_heading": "Hey {inviterName}",
  "emails.invite_accepted_email_subject": "You've got a new organization member!",
  "emails.invite_accepted_email_subject_with_organization": "{inviteeName} joined {organizationName}",
  "emails.invite_accepted_email_text":
    "Just letting you know that {inviteeName} accepted your invitation. Have fun collaborating!",
  "emails.invite_accepted_email_text_with_organization":
    "{inviteeName} accepted your invitation and joined {organizationName}.",
  "emails.invite_email_button_label": "Join organization",
  "emails.invite_email_heading": "Hey {inviteeName}",
  "emails.invite_email_text":
    "Your colleague {inviterName} invited you to join them at Formbricks. To accept the invitation, please click the link below:",
  "emails.invite_email_text_with_organization":
    "{inviterName} invited you to join {organizationName} on Formbricks. To accept the invitation, click the button below:",
  "emails.invite_member_email_subject": "You're invited to collaborate on Formbricks!",
  "emails.invite_member_email_subject_with_organization":
    "{inviterName} invited you to join {organizationName} on Formbricks",
  "emails.new_email_verification_text": "To verify your new email address, please click the button below:",
  "emails.number_variable": "Number variable",
  "emails.password_changed_email_heading": "Password changed",
  "emails.password_changed_email_text": "Your password has been changed successfully.",
  "emails.password_reset_notify_email_subject": "Your Formbricks password has been changed",
  "emails.privacy_policy": "Privacy Policy",
  "emails.reject": "Reject",
  "emails.render_email_response_value_file_upload_response_link_not_included":
    "Link to uploaded file is not included for data privacy reasons",
  "emails.render_email_response_value_signature_link_not_included":
    "Link to the signature is not included for data privacy reasons",
  "emails.sso_recovery_factors_removed_email_api_keys":
    "API keys you had created were deleted. You can create new ones in your organization settings.",
  "emails.sso_recovery_factors_removed_email_did_not_expect":
    "If you did not just sign in with single sign-on, contact your administrator immediately.",
  "emails.sso_recovery_factors_removed_email_heading": "Credentials removed from your account",
  "emails.sso_recovery_factors_removed_email_password": "Your password was removed.",
  "emails.sso_recovery_factors_removed_email_review_security": "Review security settings",
  "emails.sso_recovery_factors_removed_email_sign_in_hint":
    "You can keep signing in with single sign-on. To use a password or two-factor authentication again, set them up in your security settings.",
  "emails.sso_recovery_factors_removed_email_subject":
    "Credentials were removed from your Formbricks account",
  "emails.sso_recovery_factors_removed_email_text":
    "You just signed in with single sign-on for the first time. Because your email address had never been verified, we removed the credentials that were set on the account before:",
  "emails.sso_recovery_factors_removed_email_two_factor": "Two-factor authentication was removed.",
  "emails.member_retention_notice_email_heading": "Your account will be deactivated",
  "emails.member_retention_notice_email_keep":
    "To keep your account active, sign in before then. Once deactivated, an owner or manager of the organization can reactivate it.",
  "emails.member_retention_notice_email_sign_in": "Sign in",
  "emails.member_retention_notice_email_subject": "Your {organizationName} account will be deactivated",
  "emails.member_retention_notice_email_text":
    "You haven't used {organizationName} for a while, so its data retention policy will deactivate your account on {date}.",
  "emails.retention_notice_email_heading": "Some survey data will be removed soon",
  "emails.retention_notice_email_keep":
    "To keep any of this data, ask an owner or manager of your organization to add an exemption in its data retention settings.",
  "emails.retention_notice_email_responses_after":
    "After that date, each response is deleted once it is older than the period your organization set.",
  "emails.retention_notice_email_responses_heading": "Responses to be deleted",
  "emails.retention_notice_email_responses_item": "{count} due for deletion from {date}",
  "emails.retention_notice_email_subject": "Survey data in {organizationName} will be removed soon",
  "emails.retention_notice_email_surveys_heading": "Surveys to be archived",
  "emails.retention_notice_email_surveys_item": "archived on {archiveDate}, then deleted on {deleteDate}",
  "emails.retention_notice_email_text":
    "{organizationName} automatically deletes responses after a set time and archives surveys that haven't been used in a while. The following is due soon:",
  "emails.retention_notice_email_text_responses":
    "{organizationName} automatically deletes responses after a set time. The following is due soon:",
  "emails.retention_notice_email_text_surveys":
    "{organizationName} automatically archives surveys that haven't been used in a while. The following is due soon:",
  "emails.retention_notice_email_view_settings": "View data retention settings",
  "emails.sso_sign_in_hint_email_did_not_request":
    "If you did not request this, you can ignore this email. Nothing about your account has changed.",
  "emails.sso_sign_in_hint_email_go_to_login": "Go to sign in",
  "emails.sso_sign_in_hint_email_heading": "Sign in with single sign-on",
  "emails.sso_sign_in_hint_email_no_access":
    "If you can no longer sign in this way, contact your administrator.",
  "emails.sso_sign_in_hint_email_subject": "How to sign in to your Formbricks account",
  "emails.sso_sign_in_hint_email_text":
    "We received a request to reset the password for your Formbricks account. Your account uses single sign-on instead of a password, so there is no reset link. You sign in with:",
  "emails.sso_sign_in_hint_email_text_unavailable":
    "We received a request to reset the password for your Formbricks account. Your account signs in with single sign-on, which is not available on this Formbricks instance right now, and password sign-in is turned off. Contact your administrator to get access again.",
  "emails.response_data": "Response data",
  "emails.response_finished_email_subject": "A response for {surveyName} was completed ✅",
  "emails.schedule_your_meeting": "Schedule your meeting",
  "emails.select_a_date": "Select a date",
  "emails.survey_response_finished_email_congrats":
    "Congrats, you received a new response to your survey! Someone just completed your survey: {surveyName}",
  "emails.survey_response_finished_email_dont_want_notifications": "Don't want to get these notifications?",
  "emails.survey_response_finished_email_hey": "Hey 👋",
  "emails.survey_response_finished_email_turn_off_notifications_for_all_new_forms":
    "Turn off notifications for all newly created forms",
  "emails.survey_response_finished_email_turn_off_notifications_for_this_form":
    "Turn off notifications for this form",
  "emails.survey_response_finished_email_view_more_responses": "View {responseCount} more responses",
  "emails.survey_response_finished_email_view_survey_summary": "View survey summary",
  "emails.text_variable": "Text variable",
  "emails.verification_email_click_on_this_link": "You can also click on this link:",
  "emails.verification_email_heading": "Almost there!",
  "emails.verification_email_hey": "Hey 👋",
  "emails.verification_email_if_expired_request_new_token":
    "If it has expired please request a new token here:",
  "emails.verification_email_link_valid_for_24_hours": "The link is valid for 24 hours.",
  "emails.verification_email_request_new_verification": "Request new verification",
  "emails.verification_email_subject": "Please verify your email to use Formbricks",
  "emails.verification_email_survey_name": "Survey name",
  "emails.verification_email_take_survey": "Take survey",
  "emails.verification_email_text": "To start using Formbricks please verify your email below:",
  "emails.verification_email_thanks": "Thanks for validating your email!",
  "emails.verification_email_to_fill_survey": "To fill out the survey please click on the button below:",
  "emails.verification_email_verify_email": "Verify email",
  "emails.verification_new_email_subject": "Email change verification",
  "emails.verification_security_notice":
    "If you did not request this email change, please ignore this email or contact support immediately.",
  "emails.verified_link_survey_email_subject": "Your survey is ready to be filled out.",
  "emails.review_security_settings": "Review security settings",
  "emails.sso_identity_linked_email_heading": "{provider} sign-in added",
  "emails.sso_identity_linked_email_not_you":
    "If this wasn't you, someone may have access to your email account. Secure it, then contact your administrator.",
  "emails.sso_identity_linked_email_subject": "{provider} sign-in was added to your Formbricks account",
  "emails.sso_identity_linked_email_text":
    "You can now sign in to Formbricks with {provider}. It was added after the link we emailed to this address was opened and confirmed.",
  "emails.sso_recovery_email_expired": "If it has expired, sign in with {provider} again to get a new one.",
  "emails.sso_recovery_email_heading": "Link {provider} to your account?",
  "emails.sso_recovery_email_not_you":
    "If it wasn't you, ignore this email. Nothing changes unless you open the link and confirm.",
  "emails.sso_recovery_email_open_link": "Open the link",
  "emails.sso_recovery_email_subject": "Link your {provider} sign-in to Formbricks",
  "emails.sso_recovery_email_text":
    "Someone tried to sign in to Formbricks with {provider} using this email address. If it was you, open the link to link {provider} to your account.",
  "emails.sso_recovery_email_validity_minutes": "The link works for {minutes} minutes.",
  "emails.sso_recovery_email_validity_one_minute": "The link works for 1 minute.",
  "emails.sso_recovery_email_validity_under_a_minute": "The link works for less than a minute.",
  "emails.two_factor_changed_email_reset_password": "Reset your password",
  "emails.two_factor_changed_email_signed_out": "We signed you out on all other devices.",
  "emails.two_factor_disabled_email_heading": "Two-factor authentication is off",
  "emails.two_factor_disabled_email_not_you":
    "Didn't do this? Someone else may know your password. Reset it now, then turn two-factor authentication back on.",
  "emails.two_factor_disabled_email_not_you_no_reset":
    "Didn't do this? Someone else may know your password. Contact your administrator, then turn two-factor authentication back on.",
  "emails.two_factor_disabled_email_subject": "Two-factor authentication is off for your Formbricks account",
  "emails.two_factor_disabled_email_text":
    "Two-factor authentication was turned off for your account. Signing in now needs only your password.",
  "emails.two_factor_enabled_email_heading": "Two-factor authentication is on",
  "emails.two_factor_enabled_email_not_you":
    "Didn't do this? Someone else may know your password. Reset it now, then contact your administrator.",
  "emails.two_factor_enabled_email_not_you_no_reset":
    "Didn't do this? Someone else may know your password. Contact your administrator.",
  "emails.two_factor_enabled_email_subject": "Two-factor authentication is on for your Formbricks account",
  "emails.two_factor_enabled_email_text":
    "Two-factor authentication was turned on for your account. Signing in now needs your password and a code from your authenticator app or one of your backup codes.",
};

// Simple string replacement for placeholders like {userName}, {surveyName}, etc.
const replacePlaceholders = (text: string, replacements?: Record<string, string>): string => {
  if (!replacements) return text;

  let result = text;
  Object.entries(replacements).forEach(([key, value]) => {
    result = result.replace(new RegExp(String.raw`\{${key}\}`, "g"), value);
  });

  return result;
};

/**
 * Mock translation function for preview server
 * @param key - Translation key (e.g., "emails.forgot_password_email_heading")
 * @param replacements - Optional object with placeholder replacements
 * @returns Translated string with placeholders replaced
 */
export const t = (key: string, replacements?: Record<string, string>): string => {
  const translation = translations[key] || key;
  return replacePlaceholders(translation, replacements);
};
