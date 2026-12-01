/** Query keys for Organization settings › Brand kits and the kit editor. */
export const brandKitKeys = {
  all: ["brand-kits"] as const,
  list: (organizationId: string) => [...brandKitKeys.all, "list", organizationId] as const,
  detail: (organizationId: string, brandKitId: string) =>
    [...brandKitKeys.all, "detail", organizationId, brandKitId] as const,
};
