import { getSurveyContinuation } from "./lib/continuation";
import { createContinueKeyRoute } from "./lib/continue-key-route";
import { ZSurveyContinuationBody } from "./schemas";

export { OPTIONS } from "@/app/api/v1/client/[workspaceId]/environment/route";

/**
 * `POST /api/v2/client/{workspaceId}/survey-continuations`: the one call for the earlier answers of the
 * response this browser or app has in progress (ADR 0119). A mobile app also gets a new key's secret from it.
 */
export const POST = createContinueKeyRoute(
  "survey-continuations",
  ZSurveyContinuationBody,
  getSurveyContinuation
);
