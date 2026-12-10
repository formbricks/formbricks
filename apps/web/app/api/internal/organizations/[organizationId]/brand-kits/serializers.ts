import type { TBrandKitEmail } from "@/modules/brand-kits/email-style";
import type { TBrandKit, TBrandKitSummary, TBrandKitWorkspaceRow } from "@/modules/brand-kits/types";

/**
 * The shapes the internal brand kit routes answer, picked field by field so a change to the kit service
 * never adds a response field by itself.
 */

/** One card of Organization settings › Brand kits. */
export const serializeBrandKitSummary = (kit: TBrandKitSummary): TBrandKitSummary => ({
  id: kit.id,
  name: kit.name,
  styling: kit.styling,
  logo: kit.logo,
  faviconUrl: kit.faviconUrl,
  availability: kit.availability,
  isOrganizationDefault: kit.isOrganizationDefault,
  defaultForWorkspaces: kit.defaultForWorkspaces.map(({ id, name }) => ({ id, name })),
  surveyCount: kit.surveyCount,
  workflowCount: kit.workflowCount,
});

/**
 * A kit's email style, every field named (`null` = follow the survey style; for `styleSurveyEmails`, on).
 * Shared with v3.
 */
export const serializeBrandKitEmail = (email: TBrandKitEmail): TBrandKitEmail => ({
  logo: email.logo,
  brand: email.brand,
  brandText: email.brandText,
  cardBackground: email.cardBackground,
  cardText: email.cardText,
  canvasBackground: email.canvasBackground,
  canvasText: email.canvasText,
  footer: email.footer,
  font: email.font,
  styleSurveyEmails: email.styleSurveyEmails,
});

/** A kit as the kit editor edits it: CSS as its source, never the compiled output. */
export const serializeBrandKit = (kit: TBrandKit): TBrandKit => ({
  ...serializeBrandKitSummary(kit),
  availableWorkspaceIds: kit.availableWorkspaceIds,
  customCss: kit.customCss,
  linkPreviewImageUrl: kit.linkPreviewImageUrl,
  logoPlacement: kit.logoPlacement,
  email: serializeBrandKitEmail(kit.email),
  updatedAt: kit.updatedAt,
});

/** One workspace row of the kit editor's Settings tab. */
export const serializeBrandKitWorkspaceRow = (row: TBrandKitWorkspaceRow): TBrandKitWorkspaceRow => ({
  id: row.id,
  name: row.name,
  isAvailable: row.isAvailable,
  defaultBrandKit: { id: row.defaultBrandKit.id, name: row.defaultBrandKit.name },
  surveyCount: row.surveyCount,
  workflowCount: row.workflowCount,
});
