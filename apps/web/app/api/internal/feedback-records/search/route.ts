import { z } from "zod";
import { hubErrorToProblemResponse } from "@/app/api/v3/feedbackRecords/lib/errors";
import { searchV3FeedbackRecords } from "@/app/api/v3/feedbackRecords/lib/operations";
import { ZV3FeedbackRecordSearchFilters } from "@/app/api/v3/feedbackRecords/lib/schemas";
import { serializeV3FeedbackRecord } from "@/app/api/v3/feedbackRecords/lib/serializers";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import { retrieveFeedbackRecord } from "@/modules/hub/service";

/** Every match gets one Hub read, so the app's pages stay small; MCP and v3 keep their own larger limit. */
const MAX_HYDRATED_MATCHES = 25;
const HYDRATION_CONCURRENCY = 5;

const body = ZV3FeedbackRecordSearchFilters.strict().extend({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  limit: z.coerce.number().int().min(1).max(MAX_HYDRATED_MATCHES).optional(),
});

type TSearchPage = { data: { feedback_record_id: string }[]; meta?: unknown };

/**
 * The app and MCP use the same currently authorized search; a Topic tree is never a prerequisite.
 * The app also shows each match as a full record card, so this route adds the record to every match:
 * one Hub read per match (at most 25, five at a time), through the v3 allowlist serializer, and kept
 * only when it belongs to the searched dataset, which the search already authorized.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { body },
  handler: async ({ parsedInput, ...context }) => {
    const response = await searchV3FeedbackRecords({ ...context, ...parsedInput.body });
    if (!response.ok) return response;
    const page = (await response.json()) as TSearchPage;
    const records = await mapWithConcurrency(page.data, HYDRATION_CONCURRENCY, (match) =>
      retrieveFeedbackRecord(match.feedback_record_id)
    );
    const failed = records.find((record) => record.error && record.error.status !== 404);
    if (failed?.error)
      return hubErrorToProblemResponse(
        failed.error,
        context.requestId,
        context.instance ?? "/api/internal/feedback-records/search"
      );
    const data = page.data.map((match, index) => {
      const record = records[index].data;
      return {
        ...match,
        record:
          record && record.tenant_id === parsedInput.body.datasetId
            ? serializeV3FeedbackRecord(record)
            : null,
      };
    });
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return Response.json({ ...page, data }, { status: response.status, headers });
  },
});
