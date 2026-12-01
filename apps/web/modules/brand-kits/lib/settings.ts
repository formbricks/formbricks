import type { TBrandKit, TBrandKitAvailabilityInput, TBrandKitWorkspaceRow } from "../types";

/**
 * The kit editor's Settings tab (ENG-7666): what its Save sends for availability, which workspace rows it
 * shows and what each row's Default switch allows.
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

/** One row per workspace the draft makes the kit available in, in the rows' (name) order. */
export const getVisibleWorkspaceRows = (
  rows: TBrandKitWorkspaceRow[],
  draft: TBrandKitAvailabilityInput
): TBrandKitWorkspaceRow[] => {
  if (draft.type === "all") return rows;
  const selected = new Set(draft.workspaceIds);
  return rows.filter(({ id }) => selected.has(id));
};

/**
 * A row's Default switch. Where the kit is the default it stays on: every workspace has a default kit, so
 * it changes by making another kit the default. A workspace the kit isn't available in as saved can't take
 * it as its default until the Save.
 */
export const getDefaultSwitch = (
  row: TBrandKitWorkspaceRow,
  brandKitId: string
): { checked: boolean; disabledReason: "is_default" | "not_saved" | null } => {
  if (row.defaultBrandKit.id === brandKitId) return { checked: true, disabledReason: "is_default" };
  if (!row.isAvailable) return { checked: false, disabledReason: "not_saved" };
  return { checked: false, disabledReason: null };
};

/** The Brand kits page asks for an Organization default kit while kits exist and none is it. */
export const needsOrganizationDefault = (kits: ReadonlyArray<{ isOrganizationDefault: boolean }>): boolean =>
  kits.length > 0 && !kits.some(({ isOrganizationDefault }) => isOrganizationDefault);
