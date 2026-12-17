import type { z } from "zod";
import { problemBadRequest } from "@/app/api/v3/lib/response";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";

/**
 * A v3 operation's own body schema (its caps and refinements), run by a write tool on what it passes on,
 * because MCP has no `withV3ApiWrapper` to run it. A failure is the 400 the REST route would answer.
 */
export const parseOperationBody = <TSchema extends z.ZodType>(
  schema: TSchema,
  body: unknown,
  requestId: string
): { ok: true; data: z.infer<TSchema> } | { ok: false; response: Response } => {
  const parsed = schema.safeParse(body);
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    response: problemBadRequest(requestId, "Invalid request body", {
      invalid_params: parsed.error.issues.map((issue) => ({
        name: issue.path.join(".") || "body",
        reason: issue.message,
      })),
      instance: MCP_API_ROUTE,
    }),
  };
};
