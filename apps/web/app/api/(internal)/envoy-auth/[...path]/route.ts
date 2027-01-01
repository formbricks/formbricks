import { withRequestScope } from "@/lib/request-scope";
import { authorizeEnvoyRequest } from "@/modules/envoy-auth/service";

const handler = withRequestScope(async (request: Request): Promise<Response> => {
  return await authorizeEnvoyRequest(request);
});

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const HEAD = handler;
export const OPTIONS = handler;
