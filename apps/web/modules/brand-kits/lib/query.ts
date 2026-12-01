export const brandKitKeys = {
  all: ["brandKits"] as const,
  workspaceLists: () => [...brandKitKeys.all, "workspace"] as const,
  /** The kits a workspace's pickers offer. */
  workspaceList: (workspaceId: string) => [...brandKitKeys.workspaceLists(), workspaceId] as const,
};
