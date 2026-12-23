import "server-only";
import { isPrismaKnownRequestError } from "@formbricks/database/errors";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import type { TCreativeState } from "./creative";
import { CreativeChangedError, CreativeInvalidError } from "./creative-errors";
import {
  type TCheckedUploads,
  assertCreativeReferences,
  getDestinationPopupIssue,
  linkedPopupId,
  uploadNotRead,
} from "./creative-references";
import {
  PopupLinkedCreativesError,
  type TLinkedCreative,
  findPopupOpeners,
  unlinkArchivedPopupOpeners,
} from "./linked-creatives";
import {
  getCreativeLanguageRequests,
  getLinkedSurveyId,
  getLinkedSurveyIssue,
  toCreativeRowData,
  toCreativeState,
} from "./record";
import { type TDestinationPopupIssue, planCreativeDuplicate, planCreativeRestore } from "./reference-rules";
import {
  type TCreativeLifecycleColumns,
  type TCreativeRecord,
  type TCreativeTx,
  type TDestinationSurveyFacts,
  deleteCreativeRecord,
  ensureCreativeLanguages,
  findWorkspaceDefaultBrandKitId,
  insertCreativeRecord,
  lockCreativeRecord,
  lockDestinationPopup,
  lockDestinationSurvey,
  lockPopupForDelete,
  pauseSurveyCreativeRecords,
  replaceCreativeRecord,
  runInCreativeTransaction,
  updateCreativeLifecycleColumns,
} from "./repository";

/**
 * Creative writes (ENG-3993). Each one runs the pure rules in `write-rules.ts` against the stored facts
 * they need (`creative-references.ts`), inside the write's transaction: a survey being linked is locked the way a Restrict locks it,
 * so the two can't interleave. Callers authorize first (`authorization.ts`).
 *
 * A write to an existing creative reads it under its row lock (`lockCreativeRecord`) and plans from that
 * read, never from one taken before the transaction, so a pause, archive or survey-side unlink committed
 * meanwhile can't be undone by a request that never mentioned it (ENG-6602 review). Lock order: the
 * survey a write links comes first, then the creative's row, the order a survey-side change takes them
 * (its survey's lock, then the rows of the creatives it unlinks), so the two never deadlock.
 */

const ARCHIVED_PARAM: InvalidParam = {
  name: "archivedAt",
  reason: "This creative is archived. Restore it before editing.",
};

/**
 * Refuses a change to `record`: its precondition no longer holds (checked first, as RFC 9110 evaluates a
 * precondition before the method), or it is archived and read-only until restored.
 */
export const assertCreativeEditable = (
  record: Pick<TCreativeRecord, "updatedAt" | "archivedAt">,
  expectedUpdatedAt: Date | undefined
): void => {
  if (expectedUpdatedAt && record.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    throw new CreativeChangedError(expectedUpdatedAt, record.updatedAt);
  }
  if (record.archivedAt) throw new CreativeInvalidError([ARCHIVED_PARAM], "Creative is archived");
};

/**
 * A Pop-up created without a kit starts with the Workspace default kit (ADR 0109); it never follows that
 * default afterwards. The operation resolves it before the write, to check the caller may use it; the
 * create resolves it again inside its transaction should a caller not have.
 */
export const withDefaultBrandKit = async (
  workspaceId: string,
  state: TCreativeState,
  tx?: TCreativeTx
): Promise<TCreativeState> => {
  if (state.type !== "popup" || state.styling.brandKitId) return state;
  const brandKitId = await findWorkspaceDefaultBrandKitId(workspaceId, tx);
  return brandKitId ? { ...state, styling: { ...state.styling, brandKitId } } : state;
};

const actionClassIdsOf = (state: TCreativeState): string[] =>
  state.distribution.triggers.map(({ actionClassId }) => actionClassId);

export const createCreative = async ({
  workspaceId,
  createdBy,
  state,
  checkedUploads,
}: {
  workspaceId: string;
  createdBy: string | null;
  state: TCreativeState;
  checkedUploads?: TCheckedUploads;
}): Promise<TCreativeRecord> =>
  runInCreativeTransaction(async (tx) => {
    const created = await withDefaultBrandKit(workspaceId, state, tx);
    await assertCreativeReferences(tx, {
      workspaceId,
      creativeId: null,
      state: created,
      previous: null,
      checkedUploads,
    });
    return insertCreativeRecord(tx, {
      workspaceId,
      type: created.type,
      createdBy,
      row: toCreativeRowData(created),
      actionClassIds: actionClassIdsOf(created),
      languages: await ensureCreativeLanguages(tx, workspaceId, getCreativeLanguageRequests(created)),
    });
  });

const isRecordGone = (error: unknown): boolean =>
  isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound);

/** A creative deleted while the request was in flight reads like one the caller can't see (403). */
const rethrowGone =
  (creativeId: string) =>
  (error: unknown): never => {
    if (isRecordGone(error)) throw new ResourceNotFoundError("creative", creativeId);
    throw error;
  };

/** A write to an existing creative: the creative as it was stored before it, and after. */
export type TCreativeChange = { before: TCreativeRecord; after: TCreativeRecord };

/**
 * Plans a change from the creative as stored now (`current`), throwing `CreativeInvalidError` (or the
 * custom CSS errors) to refuse it. Runs inside the write's transaction, under the creative's row lock.
 */
export type TCreativeChangePlan = (current: TCreativeState) => Promise<TCreativeState>;

/**
 * Applies `plan` to the creative as stored now, under its row lock, and stores the result.
 * `expectedUpdatedAt` is the caller's precondition (`CreativeChangedError` when it no longer holds);
 * without one the change simply builds on whatever was committed meanwhile. `surveyIdToLink` is the
 * survey the change may link, locked before the creative (see the lock order above).
 */
export const updateCreative = async ({
  creativeId,
  workspaceId,
  expectedUpdatedAt,
  surveyIdToLink,
  popupIdToLink = null,
  plan,
  checkedUploads,
}: {
  creativeId: string;
  workspaceId: string;
  expectedUpdatedAt?: Date;
  surveyIdToLink: string | null;
  /** The Pop-up the change may link as a Destination, locked before the creative like a survey. */
  popupIdToLink?: string | null;
  plan: TCreativeChangePlan;
  /** Read against the creative as the operation loaded it (`updatedAt`); refused as changed if it moved. */
  checkedUploads?: TCheckedUploads & { readAgainstUpdatedAt: Date };
}): Promise<TCreativeChange> =>
  runInCreativeTransaction(async (tx) => {
    // Their facts are read again under these same locks by `assertCreativeReferences`, if it links them.
    if (surveyIdToLink) await lockDestinationSurvey(tx, surveyIdToLink, workspaceId);
    if (popupIdToLink && popupIdToLink !== creativeId) {
      await lockDestinationPopup(tx, popupIdToLink, workspaceId);
    }
    const before = await lockCreativeRecord(tx, creativeId, workspaceId);
    if (!before) throw new ResourceNotFoundError("creative", creativeId);
    assertCreativeEditable(before, expectedUpdatedAt);

    const previous = toCreativeState(before);
    const next = await plan(previous);
    // Rechecked against the stored links, so relinking a survey a Restrict unlinked meanwhile is refused.
    await assertCreativeReferences(tx, {
      workspaceId,
      creativeId,
      state: next,
      previous,
      checkedUploads,
      // Read against the creative as loaded before the write; it changed since, so the caller re-reads.
      uncheckedError: () =>
        checkedUploads?.readAgainstUpdatedAt
          ? new CreativeChangedError(checkedUploads.readAgainstUpdatedAt, before.updatedAt)
          : uploadNotRead(),
    });
    const after = await replaceCreativeRecord(tx, creativeId, workspaceId, {
      row: toCreativeRowData(next),
      actionClassIds: actionClassIdsOf(next),
      languages: await ensureCreativeLanguages(tx, workspaceId, getCreativeLanguageRequests(next)),
    });
    return { before, after };
  }).catch(rethrowGone(creativeId));

/** Archives the creative, writing only `archivedAt`; an archived one is returned as it is. */
export const archiveCreative = async (
  creativeId: string,
  workspaceId: string,
  now: Date
): Promise<TCreativeChange> =>
  runInCreativeTransaction(async (tx) => {
    const before = await lockCreativeRecord(tx, creativeId, workspaceId);
    if (!before) throw new ResourceNotFoundError("creative", creativeId);
    if (before.archivedAt) return { before, after: before };
    const after = await updateCreativeLifecycleColumns(tx, creativeId, workspaceId, { archivedAt: now });
    return { before, after };
  }).catch(rethrowGone(creativeId));

/**
 * The columns a restore writes: always status and `archivedAt`, the survey or the Pop-up only when it
 * unlinks it.
 */
const getRestoreColumns = (
  record: TCreativeRecord,
  survey: TDestinationSurveyFacts | null,
  popupIssue: TDestinationPopupIssue | null
) => {
  const state = toCreativeState(record);
  const restored = planCreativeRestore(
    state,
    record.surveyId ? getLinkedSurveyIssue(state, survey) : null,
    popupIssue
  );
  const columns: TCreativeLifecycleColumns = { status: restored.status, archivedAt: restored.archivedAt };
  if (record.surveyId && getLinkedSurveyId(restored) === null) columns.surveyId = null;
  if (record.popupId && restored.destination === null) columns.popupId = null;
  return columns;
};

/** How many times a restore re-reads a creative relinked to another survey or Pop-up before its lock was taken. */
const RESTORE_ATTEMPTS = 2;

type TRelinked = { relinkedTo: { surveyId: string | null; popupId: string | null } };

/**
 * Restores an archived creative (a restored one is returned as it is). Its survey is re-checked under
 * the survey's lock: one that can no longer be a Destination is unlinked, and `planCreativeRestore`
 * brings back as Draft a creative left without the Destination it needs.
 *
 * The survey is locked before the creative (see the lock order above), so it is the one `surveyId` names,
 * read before the transaction. The Pop-up an opener opens is locked before the creative too, and unlinked
 * when it is archived or gone. A creative relinked to another survey or Pop-up before the row lock was
 * taken is restored again against that one; anything that keeps moving after that is not a state a
 * restore can explain.
 */
export const restoreCreative = async (
  creativeId: string,
  workspaceId: string,
  surveyId: string | null,
  popupId: string | null = null
): Promise<TCreativeChange> => {
  let surveyToLock = surveyId;
  let popupToCheck = popupId;
  for (let attempt = 1; attempt <= RESTORE_ATTEMPTS; attempt++) {
    const restored = await runInCreativeTransaction(async (tx): Promise<TCreativeChange | TRelinked> => {
      const survey = surveyToLock ? await lockDestinationSurvey(tx, surveyToLock, workspaceId) : null;
      const popupIssue = popupToCheck
        ? await getDestinationPopupIssue(tx, popupToCheck, { workspaceId, creativeId })
        : null;
      const before = await lockCreativeRecord(tx, creativeId, workspaceId);
      if (!before) throw new ResourceNotFoundError("creative", creativeId);
      if (!before.archivedAt) return { before, after: before };
      const surveyMoved = before.surveyId !== null && before.surveyId !== surveyToLock;
      const popupMoved = before.popupId !== null && before.popupId !== popupToCheck;
      if (surveyMoved || popupMoved) {
        return { relinkedTo: { surveyId: before.surveyId, popupId: before.popupId } };
      }

      const columns = getRestoreColumns(before, survey, popupIssue);
      return { before, after: await updateCreativeLifecycleColumns(tx, creativeId, workspaceId, columns) };
    }).catch(rethrowGone(creativeId));
    if ("after" in restored) return restored;
    surveyToLock = restored.relinkedTo.surveyId;
    popupToCheck = restored.relinkedTo.popupId;
  }
  throw new Error(`Creative ${creativeId} kept changing its Destination while it was being restored`);
};

/**
 * Pauses every In progress creative the survey opens, however many, and returns their ids; `null` when
 * no such survey is in the workspace. A survey-side change, so it takes its locks in the order above:
 * the survey's first, then the creatives' rows, which the single update takes as it reaches them.
 */
export const pauseSurveyCreatives = (
  surveyId: string,
  workspaceId: string,
  now: Date
): Promise<string[] | null> =>
  runInCreativeTransaction(async (tx) => {
    if (!(await lockDestinationSurvey(tx, surveyId, workspaceId))) return null;
    return pauseSurveyCreativeRecords(tx, surveyId, workspaceId, now);
  });

/** Copies the creative into a new Draft, without counts, created by `createdBy`. */
export const duplicateCreative = async ({
  record,
  createdBy,
}: {
  record: TCreativeRecord;
  createdBy: string | null;
}): Promise<TCreativeRecord> => {
  const state = toCreativeState(record);
  const surveyId = getLinkedSurveyId(state);

  return runInCreativeTransaction(async (tx) => {
    const destinationIssue = surveyId
      ? getLinkedSurveyIssue(state, await lockDestinationSurvey(tx, surveyId, record.workspaceId))
      : null;
    const popupId = linkedPopupId(state);
    const popupIssue = popupId
      ? await getDestinationPopupIssue(tx, popupId, { workspaceId: record.workspaceId, creativeId: null })
      : null;
    const copy = planCreativeDuplicate(state, destinationIssue, popupIssue);
    // The copy links nothing new, so only its actions are checked again.
    await assertCreativeReferences(tx, {
      workspaceId: record.workspaceId,
      creativeId: null,
      state: copy,
      previous: copy,
    });
    return insertCreativeRecord(tx, {
      workspaceId: record.workspaceId,
      type: copy.type,
      createdBy,
      row: toCreativeRowData(copy),
      actionClassIds: actionClassIdsOf(copy),
      languages: await ensureCreativeLanguages(tx, record.workspaceId, getCreativeLanguageRequests(copy)),
    });
  });
};

/**
 * Deletes the creative and returns the archived openers a Pop-up's delete unlinked, for their audit
 * entries. A Pop-up that non-archived feedback buttons or banners open is refused with
 * `PopupLinkedCreativesError` (409), checked under the Pop-up's row lock (ADR 0012); its archived openers
 * are unlinked in the same transaction, so the NO ACTION foreign key never fires.
 */
export const deleteCreative = async (
  creativeId: string,
  workspaceId: string,
  type: TCreativeRecord["type"]
): Promise<TLinkedCreative[]> => {
  if (type !== "popup") {
    await deleteCreativeRecord(creativeId, workspaceId).catch(rethrowGone(creativeId));
    return [];
  }
  return runInCreativeTransaction(async (tx) => {
    if (!(await lockPopupForDelete(tx, creativeId, workspaceId))) {
      throw new ResourceNotFoundError("creative", creativeId);
    }
    const ref = { popupId: creativeId, workspaceId };
    const openers = await findPopupOpeners(tx, ref);
    if (openers.length > 0) throw new PopupLinkedCreativesError(openers);
    const unlinked = await unlinkArchivedPopupOpeners(tx, ref);
    await deleteCreativeRecord(creativeId, workspaceId, tx);
    return unlinked;
  }).catch(rethrowGone(creativeId));
};
