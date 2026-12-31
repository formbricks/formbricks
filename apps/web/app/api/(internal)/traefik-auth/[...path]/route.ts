import { NextRequest } from "next/server";
import { withRequestScope } from "@/lib/request-scope";
import { authorizeTraefikRequest } from "@/modules/traefik-auth/service";

const handler = withRequestScope(async (request: NextRequest): Promise<Response> => {
  return await authorizeTraefikRequest(request);
});

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const HEAD = handler;
export const OPTIONS = handler;
