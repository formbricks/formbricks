import { logger } from "@formbricks/logger";
import { readAuthorizationUrl } from "../../lib/authorization";

export const authorize = async (workspaceId: string, apiHost: string): Promise<string> => {
  const res = await fetch(`${apiHost}/api/v1/integrations/notion`, {
    method: "GET",
    headers: { workspaceId },
  });

  if (!res.ok) {
    const errorText = await res.text();
    logger.error({ errorText }, "authorize: Could not fetch notion config");
    throw new Error("Could not create response");
  }
  return readAuthorizationUrl(res);
};
