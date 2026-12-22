import { redirect } from "next/navigation";
import { AuthorizationError } from "@formbricks/types/errors";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { organizationSettingsPath } from "./routes";

// After the billing redirect, General is available to every remaining organization member.
export const requireSettingsPageAccess = async (
  organizationId: string,
  assertAccess: () => Promise<void>
): Promise<void> => {
  try {
    await withAuthorizationSurface("page", assertAccess);
  } catch (error) {
    if (!(error instanceof AuthorizationError)) throw error;
    redirect(organizationSettingsPath(organizationId, "general"));
  }
};
