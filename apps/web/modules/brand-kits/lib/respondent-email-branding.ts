import "server-only";

/**
 * Whether respondent emails of an organization print "This email was sent via Formbricks" (ADR 0097).
 * Every respondent email (sends, the kit preview and test email, the step preview) asks here, so the
 * organization setting is read in one place.
 *
 * Placeholder until ENG-7912 adds the organization column and its remove-branding gate: shown everywhere.
 */
export const getShowFormbricksBrandingInRespondentEmails = async (
  _organizationId: string
): Promise<boolean> => true;
