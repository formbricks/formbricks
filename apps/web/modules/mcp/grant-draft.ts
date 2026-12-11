import {
  type TMcpGrantAccessSelection,
  type TMcpGrantPermissions,
  isMcpGrantEmpty,
  restrictMcpGrantPermissionsToAccess,
} from "./grant";
import {
  type TMcpGrantAccessDraft,
  isOverMcpGrantSelectionLimit,
  isSameMcpGrantAccess,
  toMcpGrantAccessSelection,
} from "./grant-access";
import { isSameMcpGrant } from "./grant-editor";

/**
 * A grant being chosen (ENG-7150, ENG-7152, ENG-7153): its permissions and its organization & workspace
 * access, as the consent screen and Authorized apps' Edit both hold it. Pure, so the rule both share is
 * unit-tested here rather than through their components.
 */

export type TMcpGrantDraft = { permissions: TMcpGrantPermissions; access: TMcpGrantAccessDraft };

/** The grant Edit opened with; the consent screen has none to compare against. */
export type TMcpSavedGrant = { permissions: TMcpGrantPermissions; access: TMcpGrantAccessSelection };

export type TMcpGrantDraftState = {
  /**
   * The permissions the draft saves: what was chosen, without what its access can't hold (a grant that
   * selects workspaces never holds Contact directories, ADR 0042). The choice itself is kept, so switching
   * back to All access restores it.
   */
  grantPermissions: TMcpGrantPermissions;
  /** The draft gives no permission: shown as a hint, and it can't be submitted. */
  isEmpty: boolean;
  /** The access the draft saves, or `null` for a selection with nothing picked. */
  accessSelection: TMcpGrantAccessSelection | null;
  /** Whether Allow (consent) or Save (Edit) is enabled. */
  canSubmit: boolean;
};

/**
 * What the draft submits and whether it may: never a grant that gives nothing, nor a selection with
 * nothing picked or more picked than a grant holds. Against a saved grant (Edit), also never one that changes nothing.
 */
export const getMcpGrantDraftState = (
  draft: TMcpGrantDraft,
  saved: TMcpSavedGrant | null
): TMcpGrantDraftState => {
  const grantPermissions = restrictMcpGrantPermissionsToAccess(draft.permissions, draft.access.access);
  const isEmpty = isMcpGrantEmpty(grantPermissions);
  const accessSelection = toMcpGrantAccessSelection(draft.access);
  const changed =
    saved === null ||
    !isSameMcpGrant(grantPermissions, saved.permissions) ||
    (accessSelection !== null && !isSameMcpGrantAccess(accessSelection, saved.access));
  return {
    grantPermissions,
    isEmpty,
    accessSelection,
    canSubmit:
      !isEmpty && accessSelection !== null && !isOverMcpGrantSelectionLimit(accessSelection) && changed,
  };
};
