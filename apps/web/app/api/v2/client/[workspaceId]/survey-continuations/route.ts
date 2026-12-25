import { getSurveyContinuation } from "./lib/continuation";
import { createContinueKeyRoute } from "./lib/continue-key-route";

export { OPTIONS } from "@/app/api/v1/client/[workspaceId]/environment/route";

/**
 * `POST /api/v2/client/{workspaceId}/survey-continuations`: the web script's one call for the earlier answers
 * of the response this browser has in progress (ADR 0119).
 */
export const POST = createContinueKeyRoute("survey-continuations", getSurveyContinuation);
