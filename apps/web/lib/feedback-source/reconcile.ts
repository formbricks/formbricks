import "server-only";
import { logger } from "@formbricks/logger";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import {
  type HubFeedbackRecordResult,
  createFeedbackRecordsBatch,
  listFeedbackRecords,
  updateFeedbackRecord,
} from "@/modules/hub";
import type { FeedbackRecordCreateParams, FeedbackRecordUpdateParams } from "@/modules/hub/types";
import { isHubNotConfigured } from "@/modules/hub/utils";

/** Hub returns this when (tenant_id, submission_id, field_id) already exists. It is terminal. */
const CONFLICT_STATUS = 409;
/**
 * The other 409 the Hub sends on a create: a tenant data purge is running, so writes for the tenant wait.
 * Nothing exists to reconcile; the caller retries the whole batch later.
 */
const TENANT_WRITE_CONFLICT_CODE = "tenant_write_conflict";

/**
 * How many conflicts reconcile at once.
 *
 * Each one costs a lookup plus a PATCH, and a re-import is the case where *every* record conflicts —
 * so an unbounded fan-out would put IMPORT_BATCH_SIZE x mappings round trips in flight at once and
 * invite rate-limiting. The create upstream of this (`createFeedbackRecordsBatch`) is capped at the
 * same limit.
 */
const RECONCILE_CONCURRENCY = 8;

/**
 * A post-409 lookup that comes back empty is retried once after this delay.
 *
 * Hub told us the row exists, so an empty tenant-scoped read is usually read-after-write lag rather
 * than the tenant boundary being wrong. One short retry separates the two without turning a real
 * anomaly into a slow loop.
 */
const NOT_VISIBLE_RETRY_DELAY_MS = 150;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One record Hub rejected for a reason other than "already exists", with its index in the input. */
export type TReconcileFailure = {
  index: number;
  error: { status?: number; code?: string; message?: string; detail?: string };
};

export type TReconcileResult = {
  /** Records that did not exist yet. */
  created: number;
  /** Records that already existed and were re-sent so Hub could apply any change. */
  reconciled: number;
  /**
   * Records left untouched because Hub already holds a write newer than the data being reconciled.
   *
   * Not a failure: the record is correct, a fresher writer just got there first. See `snapshotAt`.
   */
  superseded: number;
  /**
   * Records Hub rejected for a reason other than "already exists".
   *
   * Returned rather than logged: the log levels on this path are an operator-visible contract
   * (ENG-1916) and belong to the caller, which knows the feedbackSourceId and reports one warn per
   * run with the per-record detail at debug. Logging here would reintroduce the per-record error
   * spam that made a single handled Hub outage look like an unhandled fault.
   */
  failures: TReconcileFailure[];
};

/**
 * Statuses where Hub may well accept the same record a moment later.
 *
 * 429 is left out on purpose: the SDK already re-sends a POST on 429, honouring `Retry-After`.
 */
const TRANSIENT_STATUSES = new Set([408, 500, 502, 503, 504]);

/**
 * True when re-sending the record could succeed. The response pipeline re-sends these itself (ENG-3884); the
 * background import fails its job before the page is checkpointed, so the queue retry re-sends them (ENG-7975).
 *
 * Status 0 is a failure without an HTTP answer — connection refused or reset, a timeout — except for the
 * unconfigured-Hub sentinel, which no retry fixes. A record with no status at all comes from reconcile's own
 * checks (e.g. a conflict not visible in the tenant), which a re-send would not change either.
 */
export const isTransientReconcileFailure = ({ error }: TReconcileFailure): boolean => {
  if (error.status === undefined) return false;
  if (error.status === 0) return !isHubNotConfigured(error);
  return TRANSIENT_STATUSES.has(error.status);
};

/** Hub's answer when it rate-limits a request. */
const RATE_LIMITED_STATUS = 429;

/**
 * True when a later import run should re-send the record: everything `isTransientReconcileFailure` accepts, plus
 * the two failures the SDK has already retried in-request — a 429, and a 409 `tenant_write_conflict` from a
 * tenant purge, which Hub says to retry unchanged.
 *
 * The response pipeline does not use this: it re-sends within seconds, while the SDK's own retries are still
 * fresh, so another immediate attempt rarely helps. The background import (ENG-7975) retries the whole job after
 * a queue backoff instead, and checkpointing past these records would mean nothing ever re-sends them.
 */
export const isRetryableOnLaterImportRun = (failure: TReconcileFailure): boolean => {
  const { status, code } = failure.error;
  if (status === RATE_LIMITED_STATUS) return true;
  if (status === CONFLICT_STATUS && code === TENANT_WRITE_CONFLICT_CODE) return true;
  return isTransientReconcileFailure(failure);
};

export type TReconcileOptions = {
  /**
   * When the records being reconciled were read from Postgres.
   *
   * Uncoordinated writers reach this module. The live pipeline and the outcome cleanup read the response
   * just before they write and check it again afterwards; the historical import can hold a page of
   * responses for a long time. If Hub's copy was updated *after* this snapshot was taken, the other
   * writer has fresher data and this PATCH would revert it — the exact stale-value defect ENG-2058
   * exists to fix, just from the other direction.
   * Pass it from any caller whose data can age; omit it to always write.
   *
   * Compares our clock against Hub's `updated_at`, so it assumes roughly synced clocks. The window
   * it guards is a long import, not milliseconds, so ordinary NTP skew does not matter.
   */
  snapshotAt?: Date;
};

const emptyResult = (): TReconcileResult => ({
  created: 0,
  reconciled: 0,
  superseded: 0,
  failures: [],
});

/**
 * Every field Hub's UpdateFeedbackRecordRequest accepts.
 *
 * `satisfies Record<keyof Required<...>, true>` is the point: each field on
 * FeedbackRecordUpdateParams is optional, so a plain object literal would happily omit a new one and
 * still compile — the record would just silently never be corrected on that field. This makes an SDK
 * bump that adds an update-eligible field a build error instead. `toUpdateParams` is checked against
 * this list at runtime by its test.
 */
export const UPDATE_FIELD_KEYS = {
  language: true,
  metadata: true,
  user_id: true,
  value_boolean: true,
  value_date: true,
  value_id: true,
  value_number: true,
  value_text: true,
} as const satisfies Record<keyof Required<FeedbackRecordUpdateParams>, true>;

/**
 * The subset of a create payload Hub accepts on a PATCH.
 *
 * Mirrors Hub's UpdateFeedbackRecordRequest exactly — see UPDATE_FIELD_KEYS. The omitted fields —
 * source_*, field_*, submission_id, collected_at — are not part of that request at all: they
 * identify the record, so changing one would mean addressing a different record rather than editing
 * this one.
 *
 * Hub reads the PATCH as a JSON merge patch (RFC 7396, Hub 0.17.0+): a missing key leaves the stored value
 * alone and `null` clears it. Every caller (pipeline-handler.ts, import.ts, deletion-cleanup's hub-outcome.ts)
 * hands this a record freshly built from the response by transform.ts, so a value_id the record lacks is a
 * choice the answer no longer has, and the PATCH says so with `null`, or Hub keeps counting the old choice.
 * A new caller passing a partial record would clear value_id: build it with transform.ts too.
 */
const toUpdateParams = (record: FeedbackRecordCreateParams): FeedbackRecordUpdateParams => ({
  // Not cleared: Hub still reads a null value_text as "leave unchanged", and transform.ts never emits a record
  // without a value, so a null here means "no answer to send", not "erase the stored answer".
  value_text: record.value_text ?? undefined,
  value_number: record.value_number,
  value_boolean: record.value_boolean,
  value_date: record.value_date,
  // The selected choice's id, which the charts group by (ENG-1673). transform.ts leaves it out when the answer
  // matches no choice, so a re-imported answer that lost its choice clears the old id instead of staying
  // counted under it (ENG-3890). On a non-choice record Hub's column is already NULL: no change, no webhook.
  value_id: record.value_id ?? null,
  metadata: record.metadata,
  language: record.language,
  // Never cleared: pipeline callers read the userId from the response's contactAttributes snapshot, the
  // historical import from the contact's live attribute, so a missing userId on one path need not mean the
  // record lost its user.
  user_id: record.user_id,
});

/** True when Hub's copy was written after we read ours, so ours is the stale one. */
const isSupersededBy = (updatedAt: string | undefined, snapshotAt: Date | undefined): boolean => {
  if (!snapshotAt || !updatedAt) return false;

  const hubWroteAt = Date.parse(updatedAt);

  return Number.isFinite(hubWroteAt) && hubWroteAt > snapshotAt.getTime();
};

type TConflictOutcome =
  | { status: "reconciled" }
  | { status: "superseded" }
  | { status: "not_visible" }
  | { status: "failed"; error: TReconcileFailure["error"] };

/**
 * Bring one already-existing record in line with what we just tried to create.
 *
 * SECURITY (ENG-2058 S1): the lookup is the tenant boundary. Hub resolves the tenant *from the
 * record id* on PATCH (`resolveFeedbackRecordTenant`) and performs no caller-side check, so any id
 * handed to it gets written. The id used here must therefore come from a lookup scoped to this
 * source's own tenant — never from an error body, a cache, or caller input. `submission_id` is a
 * globally unique cuid, but uniqueness is not an access control; the tenant_id filter is.
 */
const reconcileConflict = async (
  record: FeedbackRecordCreateParams,
  tenantId: string,
  snapshotAt: Date | undefined
): Promise<TConflictOutcome> => {
  const lookup = async () =>
    listFeedbackRecords({
      tenant_id: tenantId,
      // One-element OR lists: Hub 0.8.4 made these filters repeatable, this lookup stays single-valued.
      submission_id: [record.submission_id],
      field_id: [record.field_id],
      limit: 1,
    });

  let { data, error } = await lookup();

  if (error || !data) {
    return { status: "failed", error: { status: error?.status, message: "reconcile lookup failed" } };
  }

  if (!data.data[0]) {
    // Hub said the row exists, so an empty read here is far more likely to be replication lag than a
    // boundary violation. Retry once before treating it as an anomaly.
    await sleep(NOT_VISIBLE_RETRY_DELAY_MS);
    ({ data, error } = await lookup());

    if (error || !data) {
      return { status: "failed", error: { status: error?.status, message: "reconcile lookup failed" } };
    }
  }

  const existing = data.data[0];

  if (!existing) {
    // Still nothing after a retry: Hub's uniqueness index and this tenant's view disagree. Never
    // guess at an id to patch — silently skipping is how the stale-data bug this module exists to
    // fix got in originally. The caller logs these once per run rather than once per record.
    return { status: "not_visible" };
  }

  if (isSupersededBy(existing.updated_at, snapshotAt)) {
    return { status: "superseded" };
  }

  // Always PATCH rather than diffing here. Hub's own FieldsChangedFrom is comparison-based, so an
  // unchanged payload fires no event and costs no LLM enrichment — while re-implementing that
  // comparison in TS risks a subtle date/number mismatch that silently fails to correct stale data,
  // which is the exact defect being fixed.
  const updated = await updateFeedbackRecord(existing.id, toUpdateParams(record));

  if (updated.error) {
    return { status: "failed", error: { status: updated.error.status, message: "reconcile update failed" } };
  }

  return { status: "reconciled" };
};

/** One record Hub rejected as already existing, with its index in the input. */
type TConflict = { record: FeedbackRecordCreateParams; index: number };

/** Hub's batch response, split by what each outcome obliges the caller to do next. */
type TBatchPartition = {
  created: number;
  conflicts: TConflict[];
  failures: TReconcileFailure[];
};

/**
 * Sort the batch create's per-record outcomes into landed, needs-reconciling, and genuinely failed.
 *
 * A 409 is not a failure — see `reconcileFeedbackRecords`.
 */
const partitionBatchOutcomes = (
  records: FeedbackRecordCreateParams[],
  outcomes: HubFeedbackRecordResult[]
): TBatchPartition => {
  const partition: TBatchPartition = { created: 0, conflicts: [], failures: [] };

  for (const [index, outcome] of outcomes.entries()) {
    const { error } = outcome;

    if (!error) {
      partition.created += 1;
    } else if (error.status === CONFLICT_STATUS && error.code !== TENANT_WRITE_CONFLICT_CODE) {
      const record = records[index];
      if (record) {
        partition.conflicts.push({ record, index });
      }
    } else {
      partition.failures.push({
        index,
        error: {
          status: error.status,
          code: error.code,
          message: error.message,
          detail: error.detail,
        },
      });
    }
  }

  return partition;
};

type TResolvedConflict = { index: number; fieldId: string; outcome: TConflictOutcome };

type TConflictTally = {
  reconciled: number;
  superseded: number;
  /** Conflicts Hub reported but this tenant cannot see. Also counted in `failures`. */
  notVisible: { index: number; fieldId: string }[];
  failures: TReconcileFailure[];
};

/** Fold the per-conflict outcomes into the counts the caller reports. */
const tallyConflictOutcomes = (resolved: TResolvedConflict[]): TConflictTally => {
  const tally: TConflictTally = { reconciled: 0, superseded: 0, notVisible: [], failures: [] };

  for (const { index, fieldId, outcome } of resolved) {
    if (outcome.status === "reconciled") {
      tally.reconciled += 1;
    } else if (outcome.status === "superseded") {
      tally.superseded += 1;
    } else if (outcome.status === "not_visible") {
      tally.notVisible.push({ index, fieldId });
      tally.failures.push({ index, error: { message: "conflict not visible in tenant" } });
    } else {
      tally.failures.push({ index, error: outcome.error });
    }
  }

  return tally;
};

/**
 * Send feedback records to Hub, correcting any that already exist.
 *
 * Optimistic on purpose: create everything first, then reconcile only what came back 409. With no
 * conflicts — a fresh source, or a finish with no prior partial — this costs exactly what a plain
 * batch create costs. Only genuine overlap pays for the extra lookup and update.
 *
 * A 409 is not a failure. It is the normal shape of re-importing a response that was already
 * ingested as a partial, and treating it as an error is what produced both the stale values in Hub
 * and the wall of false "Failed to create FeedbackRecord" logs.
 *
 * Never logs record contents: respondent free text is PII.
 */
export const reconcileFeedbackRecords = async (
  records: FeedbackRecordCreateParams[],
  tenantId: string,
  { snapshotAt }: TReconcileOptions = {}
): Promise<TReconcileResult> => {
  if (records.length === 0) {
    return emptyResult();
  }

  const { results } = await createFeedbackRecordsBatch(records);
  const { created, conflicts, failures } = partitionBatchOutcomes(records, results);

  const resolved = await mapWithConcurrency(conflicts, RECONCILE_CONCURRENCY, async ({ record, index }) => ({
    index,
    fieldId: record.field_id,
    outcome: await reconcileConflict(record, tenantId, snapshotAt),
  }));

  const tally = tallyConflictOutcomes(resolved);

  if (tally.notVisible.length > 0) {
    // One line per run, not per record — the per-record spam is what ENG-1916 removed. Still at
    // error rather than the caller's outage summary: this is the tenant boundary disagreeing with
    // Hub's uniqueness index after a retry, which is an invariant breach, not a handled outage.
    logger.error(
      { tenantId, count: tally.notVisible.length, fieldIds: tally.notVisible.map(({ fieldId }) => fieldId) },
      "FeedbackSource reconcile: conflicts reported but no record visible in this tenant"
    );
  }

  return {
    created,
    reconciled: tally.reconciled,
    superseded: tally.superseded,
    // Batch failures before conflict failures, matching the order the two passes produce them.
    failures: [...failures, ...tally.failures],
  };
};
