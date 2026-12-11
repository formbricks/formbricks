import "server-only";
import {
  SURVEY_SCOPED_RESOURCE_TYPES,
  type TAuthzedSourceRef,
  findMismatchedPermissionRelations,
  findUnprojectedSourceRefs,
  summarizeObservation,
} from "./backfill-diff";
import { observeResources } from "./backfill-observation";
import { sweepGlobalOrphans } from "./backfill-orphans";
import { type TAuthzedSurveySource } from "./backfill-source";
import {
  type TRunContext,
  recordFailure,
  recordMismatchedPermissions,
  recordProjectionFailure,
} from "./backfill-state";
import { NO_TARGETS, reconcileTargets } from "./backfill-targets";
import { AUTHZED_BACKFILL_SURVEY_PAGE_SIZE } from "./constants";

/**
 * One page of the `survey` scope: observe each survey's relationships, then converge them.
 *
 * Orphans — relationships on surveys whose row is gone — are not reachable from a page of existing
 * rows; the scope's own sweep finds those, exactly as the full sweep does for organizations.
 */
const processSurveyPage = async (ctx: TRunContext, surveyIds: ReadonlyArray<string>): Promise<void> => {
  const { state } = ctx;
  state.scanned += surveyIds.length;

  let source: TAuthzedSurveySource;
  try {
    source = await ctx.sourceReads.readSurveySource(surveyIds);
  } catch (error) {
    recordFailure(state, "", error);

    return;
  }

  if (ctx.mode === "dry_run") {
    try {
      const observation = await observeResources(
        ctx.client,
        source.surveyIds.map((surveyId) => ({ resourceId: surveyId, resourceType: "survey" }))
      );
      const summary = summarizeObservation(observation.relationships);
      state.missingCount += findUnprojectedSourceRefs(
        source.surveyIds.map((surveyId): TAuthzedSourceRef => ({ kind: "survey", surveyId })),
        summary.sourceRefs
      ).length;
      recordMismatchedPermissions(
        state,
        findMismatchedPermissionRelations(source.expectedRelationships, summary.managedRelationships)
      );
    } catch (error) {
      state.truncated = true;
      recordFailure(state, "", error);
    }

    return;
  }

  const failure = await reconcileTargets(ctx.apply, { ...NO_TARGETS, surveyIds: source.surveyIds });
  if (failure) {
    recordProjectionFailure(state, "", failure);

    return;
  }

  state.reconciled += source.surveyIds.length;
};

/** Walk every survey by keyset page, then sweep survey relationships for rows that are gone. */
export const runSurveyScope = async (ctx: TRunContext, afterSurveyId?: string): Promise<void> => {
  let cursor = afterSurveyId;

  for (;;) {
    let surveyIds: ReadonlyArray<string>;
    try {
      surveyIds = await ctx.sourceReads.readSurveyIdPage({
        afterSurveyId: cursor,
        limit: AUTHZED_BACKFILL_SURVEY_PAGE_SIZE,
      });
    } catch (error) {
      ctx.state.truncated = true;
      recordFailure(ctx.state, "", error);
      break;
    }

    if (surveyIds.length === 0) break;

    // Keyset pagination: the next page starts after this one, and pages are bounded on purpose.
    await processSurveyPage(ctx, surveyIds); // NOSONAR
    cursor = surveyIds.at(-1);
    ctx.state.lastSurveyId = cursor ?? ctx.state.lastSurveyId;
  }

  try {
    await sweepGlobalOrphans(ctx, SURVEY_SCOPED_RESOURCE_TYPES);
  } catch (error) {
    ctx.state.truncated = true;
    recordFailure(ctx.state, "", error);
  }
};
