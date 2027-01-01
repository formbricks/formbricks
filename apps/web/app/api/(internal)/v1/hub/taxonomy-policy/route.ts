import { env } from "@/lib/env";
import { withRequestScope } from "@/lib/request-scope";
import { getTopicOrganizationPolicy } from "@/modules/hub/organization-policy";

// Hub is a separately deployed machine consumer. This versioned callback accepts its dedicated
// service credential, never a browser session or an organization API key (ADR 0059).
export const GET = withRequestScope(
  (request: Request): Promise<Response> =>
    getTopicOrganizationPolicy(request, env.TAXONOMY_ORGANIZATION_POLICY_TOKEN)
);
