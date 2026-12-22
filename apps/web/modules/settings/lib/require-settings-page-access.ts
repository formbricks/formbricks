import { withAuthorizationSurface } from "@/lib/authorization/context";

export const requireSettingsPageAccess = async (
  _organizationId: string,
  assertAccess: () => Promise<void>
): Promise<void> => {
  await withAuthorizationSurface("page", assertAccess);
};
