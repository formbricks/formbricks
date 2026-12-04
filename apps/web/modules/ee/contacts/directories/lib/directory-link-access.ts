import { ContactDirectoryContentsNotWritableError } from "./directory-errors";

/**
 * Who may link a workspace into a contact directory (ENG-7746, ADR 0065). A link gives write on the
 * directory's contents through the new workspace, so it needs a permission that already covers them.
 */

/** The caller's write reach, resolved before the save; the save judges it against what its lock shows. */
export type TDirectoryContentsWriteAccess = Readonly<{
  /** The organization's workspaces the caller holds write on, an MCP grant's reach applied. */
  writableWorkspaceIds: ReadonlyArray<string>;
  /**
   * Whether the caller's access covers every directory of the organization: `granted` for organization
   * manage (an Owner or Manager session, or an MCP grant selecting the whole organization whose user is
   * one); `whenEveryWorkspaceWritable` for an API key, which covers it when it writes every workspace of
   * the organization; `denied` otherwise.
   */
  wholeOrganization: "granted" | "whenEveryWorkspaceWritable" | "denied";
}>;

/**
 * Throws {@link ContactDirectoryContentsNotWritableError} unless the caller may link a workspace into the
 * directory as the save finds it under its lock:
 *
 * - with workspaces, the caller must write one of them, the contents write the link would grant;
 * - with none but holding contents (contacts, custom attribute keys or shared segments, which unlinking
 *   and archiving keep, ADR 0063), the caller's access must cover the whole organization;
 * - with none and no contents, there is nothing to reach, and anyone authorized for the link may make it.
 *
 * `holdsContents` and `organizationWorkspaceIds` are read only when the decision needs them.
 */
export const assertMayLinkInto = async ({
  linkedWorkspaceIds,
  access,
  holdsContents,
  organizationWorkspaceIds,
}: {
  linkedWorkspaceIds: ReadonlyArray<string>;
  access: TDirectoryContentsWriteAccess;
  holdsContents: () => Promise<boolean>;
  organizationWorkspaceIds: () => Promise<ReadonlyArray<string>>;
}): Promise<void> => {
  const writable = new Set(access.writableWorkspaceIds);
  if (linkedWorkspaceIds.length > 0) {
    if (!linkedWorkspaceIds.some((id) => writable.has(id))) {
      throw new ContactDirectoryContentsNotWritableError();
    }
    return;
  }

  if (access.wholeOrganization === "granted" || !(await holdsContents())) return;
  if (access.wholeOrganization === "whenEveryWorkspaceWritable") {
    const workspaceIds = await organizationWorkspaceIds();
    // Never empty, since the workspace being linked is one; checked so an empty list can't pass.
    if (workspaceIds.length > 0 && workspaceIds.every((id) => writable.has(id))) return;
  }
  throw new ContactDirectoryContentsNotWritableError();
};
