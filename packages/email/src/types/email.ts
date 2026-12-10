export interface TEmailTemplateLegalProps {
  privacyUrl?: string;
  termsUrl?: string;
  imprintUrl?: string;
  imprintAddress?: string;
}

/**
 * The logo of an email in Formbricks' look: no URL shows the Formbricks logo, `hideLogo` shows none at all.
 * Team emails take it from the organization default kit's email logo (ENG-7916).
 */
export interface TEmailTemplateLogoProps {
  logoUrl?: string;
  /** The kit's email logo is "none": render no logo, not even the Formbricks fallback. */
  hideLogo?: boolean;
}
