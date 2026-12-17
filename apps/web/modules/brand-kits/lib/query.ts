/** Query keys for Organization settings › Brand kits, the kit editor and the workspace kit pickers. */
export const brandKitKeys = {
  all: ["brandKits"] as const,
  list: (organizationId: string) => [...brandKitKeys.all, "list", organizationId] as const,
  detail: (organizationId: string, brandKitId: string) =>
    [...brandKitKeys.all, "detail", organizationId, brandKitId] as const,
  /** The kit editor's Settings tab rows: every workspace with its default and survey count. */
  workspaces: (organizationId: string, brandKitId: string) =>
    [...brandKitKeys.all, "workspaces", organizationId, brandKitId] as const,
  /** The Email tab's preview of one unsaved draft (its JSON), so each draft renders once. */
  emailPreview: (organizationId: string, brandKitId: string, draftJson: string) =>
    [...brandKitKeys.all, "emailPreview", organizationId, brandKitId, draftJson] as const,
  workspaceLists: () => [...brandKitKeys.all, "workspace"] as const,
  /** The kit a survey uses, by survey. */
  survey: (surveyId: string) => [...brandKitKeys.all, "survey", surveyId] as const,
  /** The compiled CSS of a kit picked in a workspace's survey editor. */
  previewCss: (workspaceId: string, brandKitId: string) =>
    [...brandKitKeys.all, "previewCss", workspaceId, brandKitId] as const,
  /** The kits a workspace's pickers offer. */
  workspaceList: (workspaceId: string) => [...brandKitKeys.workspaceLists(), workspaceId] as const,
};
