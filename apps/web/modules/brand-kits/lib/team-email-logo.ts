import "server-only";
import { getOrganizationDefaultBrandKitEmailSource } from "./email-source";
import { type TEmailStyleKit, resolveEmailStyle } from "./resolve-email-style";

/** The logo props of an `EmailTemplate` in Formbricks' look: no URL and not hidden is the Formbricks logo. */
export type TTeamEmailLogo = { logoUrl: string | undefined; hideLogo: boolean };

/** The Formbricks logo, for an email without a kit. */
const FORMBRICKS_LOGO: TTeamEmailLogo = { logoUrl: undefined, hideLogo: false };

/**
 * The logo a kit gives an email in Formbricks' look (a team email, or a survey email its kit keeps unstyled):
 * the kit's resolved email logo; no logo when its email logo is "none"; the Formbricks logo when its email
 * logo follows a survey logo it doesn't show. Everything else about such an email keeps Formbricks' look.
 */
export const getKitEmailLogoWithoutStyle = (kit: TEmailStyleKit): TTeamEmailLogo => {
  if (kit.email?.logo?.type === "none") return { logoUrl: undefined, hideLogo: true };
  // The branding flag only shapes the footer, which these emails don't take from the kit.
  const { logoUrl } = resolveEmailStyle(kit, true);
  return { logoUrl: logoUrl ?? undefined, hideLogo: false };
};

/**
 * The logo a team email shows (invites, notifications, exports, retention notices, the embed preview email):
 * the organization default kit's ({@link getKitEmailLogoWithoutStyle}), or the Formbricks logo when the
 * organization has no default kit.
 */
export const getTeamEmailLogo = async (organizationId: string): Promise<TTeamEmailLogo> => {
  const kit = await getOrganizationDefaultBrandKitEmailSource(organizationId);
  return kit ? getKitEmailLogoWithoutStyle(kit) : FORMBRICKS_LOGO;
};
