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
});

/** A kit as the kit editor edits it: CSS as its source, never the compiled output. */
export const serializeBrandKit = (kit: TBrandKit): TBrandKit => ({
  ...serializeBrandKitSummary(kit),
  availableWorkspaceIds: kit.availableWorkspaceIds,
  customCss: kit.customCss,
  linkPreviewImageUrl: kit.linkPreviewImageUrl,
  logoPlacement: kit.logoPlacement,
  updatedAt: kit.updatedAt,
});

/** One workspace row of the kit editor's Settings tab. */
export const serializeBrandKitWorkspaceRow = (row: TBrandKitWorkspaceRow): TBrandKitWorkspaceRow => ({
  id: row.id,
  name: row.name,
  isAvailable: row.isAvailable,
  defaultBrandKit: { id: row.defaultBrandKit.id, name: row.defaultBrandKit.name },
  surveyCount: row.surveyCount,
});
