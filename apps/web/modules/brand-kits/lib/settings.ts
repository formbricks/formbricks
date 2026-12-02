import type { TBrandKit, TBrandKitAvailabilityInput } from "../types";

/**
 * The kit editor's Settings tab (ENG-7666): what its Save sends for availability.
 */

/** The draft availability to send with the Save, or `null` while it matches what is saved. */
export const getAvailabilityChange = (
  saved: Pick<TBrandKit, "availability" | "availableWorkspaceIds">,
  draft: TBrandKitAvailabilityInput
): TBrandKitAvailabilityInput | null => {
  if (draft.type === "all") return saved.availability === "all" ? null : draft;
  if (saved.availability === "all") return draft;
  const savedIds = new Set(saved.availableWorkspaceIds);
  const isSame =
    savedIds.size === draft.workspaceIds.length && draft.workspaceIds.every((id) => savedIds.has(id));
  return isSame ? null : draft;
};

/** The Brand kits page asks for an Organization default kit while kits exist and none is it. */
export const needsOrganizationDefault = (kits: ReadonlyArray<{ isOrganizationDefault: boolean }>): boolean =>
  kits.length > 0 && !kits.some(({ isOrganizationDefault }) => isOrganizationDefault);
