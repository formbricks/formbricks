import "server-only";
import { getOrganizationDefaultBrandKitEmailSource } from "./email-source";
import { resolveEmailStyle } from "./resolve-email-style";

/** The logo props of a team email's `EmailTemplate`: no URL and not hidden is the Formbricks logo. */
export type TTeamEmailLogo = { logoUrl: string | undefined; hideLogo: boolean };

/**
 * The logo a team email shows (invites, notifications, exports, retention notices, the embed preview email):
 * the organization default kit's resolved email logo; no logo when that kit's email logo is "none"; the
 * Formbricks logo when there is no default kit or its email logo follows a survey logo it doesn't show.
 * Everything else about a team email keeps Formbricks' look.
 */
export const getTeamEmailLogo = async (organizationId: string): Promise<TTeamEmailLogo> => {
  const kit = await getOrganizationDefaultBrandKitEmailSource(organizationId);
  if (!kit) return { logoUrl: undefined, hideLogo: false };
  if (kit.email.logo?.type === "none") return { logoUrl: undefined, hideLogo: true };
  // The branding flag only shapes the footer, which team emails don't take from the kit.
  const { logoUrl } = resolveEmailStyle(kit, true);
  return { logoUrl: logoUrl ?? undefined, hideLogo: false };
};
