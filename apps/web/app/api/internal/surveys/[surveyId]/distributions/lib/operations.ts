import "server-only";
import { logger } from "@formbricks/logger";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemBadRequest, problemForbidden } from "@/app/api/v3/lib/problem-response";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveStatsRange } from "@/lib/stats-range";
import { getDistribution, getDistributionSurvey } from "@/modules/distributions/lib/service";
import { getDistributionResponseShares, getDistributionTimeSeries } from "@/modules/distributions/lib/stats";

// The Distributions tab's numbers that the v3 API leaves out (spec "Numbers": no time series in the API).
// Both ask `survey.read`, as the v3 distribution reads do, so an unknown, restricted or foreign survey
// answers the same 403.

type TContext = { authentication: TV3Authentication; requestId: string; instance: string };

const CACHE = "private, no-store";

/**
 * `GET /api/internal/surveys/{surveyId}/distributions/{distributionId}/stats?from=&to=`: a distribution's
 * opens, responses and completion rate per UTC day, their totals, and a Social post's split by network.
 */
export async function getDistributionStatsOperation({
  surveyId,
  distributionId,
  query,
  ...ctx
}: TContext & {
  surveyId: string;
  distributionId: string;
  query: { from?: string; to?: string };
}): Promise<Response> {
  const access = await requireSurveyActionAccess({ ...ctx, surveyId, action: "survey.read" });
  if (access instanceof Response) return access;

  try {
    const [survey, distribution] = await Promise.all([
      getDistributionSurvey(surveyId),
      getDistribution(surveyId, distributionId),
    ]);
    // A distribution of another survey answers as an unknown one.
    if (!survey || !distribution) return problemForbidden(ctx.requestId, undefined, ctx.instance);

    const resolved = resolveStatsRange(query, new Date());
    if (!resolved.ok) {
      return problemBadRequest(ctx.requestId, "The date range is invalid.", {
        invalid_params: [resolved.invalidParam],
        instance: ctx.instance,
      });
    }

    const series = await getDistributionTimeSeries({ survey, distribution, range: resolved.range });
    return successResponse({ ...resolved.range, ...series }, { requestId: ctx.requestId, cache: CACHE });
  } catch (error) {
    return mapV3ThrownError(error, {
      log: logger.withContext({ requestId: ctx.requestId }),
      requestId: ctx.requestId,
      instance: ctx.instance,
      operation: "distributions.stats",
    });
  }
}

/**
 * `GET /api/internal/surveys/{surveyId}/distributions/response-shares`: every distribution's share of the
 * survey's responses, archived ones included, for the list's "% of responses" column.
 */
export async function getDistributionResponseSharesOperation({
  surveyId,
  ...ctx
}: TContext & { surveyId: string }): Promise<Response> {
  const access = await requireSurveyActionAccess({ ...ctx, surveyId, action: "survey.read" });
  if (access instanceof Response) return access;

  try {
    const survey = await getDistributionSurvey(surveyId);
    if (!survey) return problemForbidden(ctx.requestId, undefined, ctx.instance);

    const shares = await getDistributionResponseShares(survey);
    return successResponse(
      [...shares].map(([distributionId, share]) => ({ distributionId, share })),
      { requestId: ctx.requestId, cache: CACHE }
    );
  } catch (error) {
    return mapV3ThrownError(error, {
      log: logger.withContext({ requestId: ctx.requestId }),
      requestId: ctx.requestId,
      instance: ctx.instance,
      operation: "distributions.response-shares",
    });
  }
}
