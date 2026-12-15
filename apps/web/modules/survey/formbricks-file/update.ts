import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { preservePhotoOptimization } from "@formbricks/types/photo-optimization";
import type { TSurvey, TSurveyStatus } from "@formbricks/types/surveys/types";
import { getV3CustomCssPrincipal } from "@/app/api/v3/lib/custom-css-rate-limit";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { surveyToV3Distribution } from "@/app/api/v3/surveys/distribution";
import { isPlainObject } from "@/app/api/v3/surveys/guards";
import { getSessionUserId } from "@/app/api/v3/surveys/lib/operations";
import { patchV3Survey } from "@/app/api/v3/surveys/patch-entry";
import { V3SurveyArchivedError, assertV3SurveyPrecondition } from "@/app/api/v3/surveys/patch-write-outcomes";
import { prepareV3SurveyPatchInput } from "@/app/api/v3/surveys/prepare";
import { V3SurveyReferenceValidationError } from "@/app/api/v3/surveys/reference-validation";
import { ZV3CreateSurveyBody, formatV3ZodInvalidParams } from "@/app/api/v3/surveys/schemas";
import { areV3SurveyTargetingFiltersEqual } from "@/app/api/v3/surveys/targeting";
import { type TAuthorizationActor, can } from "@/lib/authorization";
import { isOwnPrivateSegment } from "@/lib/survey/segment-ownership";
import { selectSurveyWithCustomCss } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { runInSurveyWriteTransaction } from "@/lib/survey/write-transaction";
import { lockWorkspaceDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { isAppSurveyBlockedFromPublishing } from "@/modules/ee/creatives/lib/survey-publish";
import type { TSurveyImportFileDraft } from "@/modules/survey/import/core/draft";
import { nameFromSurvey } from "@/modules/survey/import/core/errors";
import { getImporterTranslate } from "@/modules/survey/import/core/imported-survey-name";
import type { TSurveyImportPipelineIssue } from "@/modules/survey/import/core/report";
import type {
  TSurveyImportMatch,
  TSurveyImportTriggersChoice,
  TSurveyImportTriggersState,
} from "@/modules/survey/import/types";
import type { TFormbricksFileReferences, TFormbricksFileSource } from "./envelope";
import { prepareFormbricksFileDraft, refuseDraft, withTargetTriggers } from "./import";
import { readFormbricksFileUpdateContent } from "./read";
import {
  type TFormbricksFileCreatedReferences,
  type TFormbricksFileReferencePlan,
  applyFormbricksFileReferences,
  fitFormbricksFileEmbeddedFields,
  linkFormbricksFileSharedFields,
  planFormbricksFileReferences,
} from "./resolve";
import { getFormbricksFileRemovals } from "./update-diff";

/**
 * Updating a survey from a Formbricks file (ENG-6851, decisions 8, 10, 11, 14 and 22): the Match the
 * preview offers, and the Update it commits.
 *
 * An Update replaces the survey's content with the file's and keeps everything else: its id, status,
 * responses, name, settings and styling. It never writes an active survey, and never writes over edits
 * made since the file was exported unless the user says so ("Update anyway"), which is checked against
 * the survey as the review read it instead.
 */

/**
 * What an Update writes: the content a Formbricks file carries. Never `name`, `status`, `metadata` (the
 * link survey's share settings) or `customCss` (styling). `type` and `defaultLanguage` are sent as the
 * v3 patch takes them — checked against the survey, so a file of another type or default language is
 * refused naming the field rather than half-applied. The file's triggers go only when the user chose
 * them, and never its display settings: those are the survey's settings (see `toUpdatePatch`).
 */
const UPDATE_CONTENT_KEYS = [
  "type",
  "defaultLanguage",
  "languages",
  "showLanguageSwitch",
  "autoSelectLanguage",
  "welcomeCard",
  "blocks",
  "endings",
  // ENG-6932: the rules before the first question are logic, which a file carries.
  "startLogic",
  "hiddenFields",
  "variables",
  // ENG-6930: the typed fields, calculated dates included, which `variables` leaves out.
  "embeddedFields",
  "targeting",
] as const;

/**
 * What the file's targeting does to a survey on a saved segment, one it doesn't own alone (ENG-7746):
 * nothing to decide (`none`: no segment of that kind, or no targeting in the file), the survey's own
 * targeting coming back (`keep`), or a change that moves it to a private segment of its own (`detach`).
 *
 * A file never names a segment: its export carries the segment's filters. So filters equal to the saved
 * segment's are what the survey already has, and the Update keeps the survey on the segment rather than
 * detaching it, which the v3 patch does for any `{ filters }` it is sent on such a survey. Only different
 * filters detach, and the preview warns about it (`targeting_detached`).
 */
const getSavedSegmentTargeting = (
  survey: Pick<TSurvey, "id" | "type" | "segment">,
  draft: Record<string, unknown>
): "none" | "keep" | "detach" => {
  const segment = survey.segment;
  if (survey.type !== "app" || !segment || isOwnPrivateSegment(survey, segment.id)) return "none";
  if (!isPlainObject(draft.targeting)) return "none";
  return areV3SurveyTargetingFiltersEqual(segment.filters, draft.targeting.filters) ? "keep" : "detach";
};

/** The preview's warning that the Update moves the survey off its saved segment, or none. */
const getTargetingIssues = (survey: TSurvey, draft: TSurveyImportFileDraft): TSurveyImportPipelineIssue[] =>
  survey.segment && getSavedSegmentTargeting(survey, draft) === "detach"
    ? [{ code: "targeting_detached", severity: "warning", params: { segment: survey.segment.title } }]
    : [];

/** The survey is active: an Update never writes over a survey that is collecting responses. */
export class SurveyImportUpdateActiveError extends Error {
  constructor() {
    super("Active surveys cannot be updated from a file");
    this.name = "SurveyImportUpdateActiveError";
  }
}

/** The action class ids the draft's triggers name, in the file's ids. */
const getDraftTriggerIds = (draft: Record<string, unknown>): string[] => {
  const distribution = isPlainObject(draft.distribution) ? draft.distribution : {};
  return (Array.isArray(distribution.triggers) ? distribution.triggers : [])
    .map((trigger: unknown) => (isPlainObject(trigger) ? trigger.actionClassId : undefined))
    .filter((id): id is string => typeof id === "string");
};

/**
 * Whether the file's triggers, resolved in the workspace, are the survey's, and if not whether the
 * user may take them: not when they would leave a live app survey with nothing to show it.
 */
const getTriggersState = async ({
  survey,
  draft,
  plan,
  currentActionClassIds,
}: {
  survey: { id: string; workspaceId: string; type: TSurvey["type"]; status: TSurveyStatus };
  draft: Record<string, unknown>;
  plan: TFormbricksFileReferencePlan;
  currentActionClassIds: ReadonlySet<string>;
}): Promise<TSurveyImportTriggersState> => {
  if (survey.type !== "app") return "same";

  const targets = [...new Set(getDraftTriggerIds(draft))].map((id) => plan.actionClasses.get(id));
  // An action the import would create is one the survey cannot have yet.
  const targetIds = targets.flatMap((target) => (target && "id" in target ? [target.id] : []));
  const same =
    targetIds.length === targets.length &&
    targetIds.length === currentActionClassIds.size &&
    targetIds.every((id) => currentActionClassIds.has(id));
  if (same) return "same";

  const blocked = await isAppSurveyBlockedFromPublishing({
    surveyId: survey.id,
    workspaceId: survey.workspaceId,
    type: survey.type,
    status: survey.status,
    triggers: targets,
  });
  return blocked ? "keep_only" : "differ";
};

/** A survey an import may offer to update, as the Update reads it, and whether it has responses. */
export interface TUpdatableSurvey {
  survey: TSurvey;
  hasResponses: boolean;
}

/**
 * The survey an import may offer to update (its Match): `surveyId`, as a file names it, when that survey
 * is in `workspaceId`, not archived, and one `actor` may edit. Anything else — a malformed id, another
 * workspace's survey, an archived one, one the user may only read — is `null`, the same as a survey
 * that never existed, so an import cannot be used to learn about surveys the user cannot see. The one
 * gate every import's Match goes through: a Formbricks file's and an Excel export's (ENG-6809).
 *
 * The workspace and the archive are matched in the query itself; the caller has already checked that the
 * user may write in the workspace.
 */
export const findUpdatableSurvey = async ({
  surveyId,
  workspaceId,
  actor,
}: {
  surveyId: string;
  workspaceId: string;
  actor: TAuthorizationActor | null;
}): Promise<TUpdatableSurvey | null> => {
  if (!actor || !ZId.safeParse(surveyId).success) return null;

  // The survey as the Update reads it, so the preview runs the Update's own checks on it.
  const row = await prisma.survey.findFirst({
    where: { id: surveyId, workspaceId, archivedAt: null },
    select: { ...selectSurveyWithCustomCss, responses: { select: { id: true }, take: 1 } },
  });
  if (!row) return null;
  if (!(await can(actor, "survey.write", { type: "survey", id: row.id }))) return null;
  const { responses, ...stored } = row;
  return { survey: transformPrismaSurvey<TSurvey>(stored), hasResponses: responses.length > 0 };
};

/**
 * The Match for a previewed Formbricks file: the survey it was exported from, if `findUpdatableSurvey`
 * finds it.
 */
export const findFormbricksFileMatch = async ({
  source,
  workspaceId,
  actor,
  draft,
  plan,
}: {
  source: TFormbricksFileSource | null;
  workspaceId: string;
  actor: TAuthorizationActor | null;
  /** The fitted draft, in the file's action class ids. */
  draft: TSurveyImportFileDraft;
  plan: TFormbricksFileReferencePlan;
}): Promise<TSurveyImportMatch | null> => {
  if (!source) return null;
  const found = await findUpdatableSurvey({ surveyId: source.surveyId, workspaceId, actor });
  if (!found) return null;
  return buildFormbricksFileMatch({ ...found, exportedUpdatedAt: source.updatedAt, draft, plan });
};

/**
 * The Match for a survey `findUpdatableSurvey` found: a Formbricks file's source, or the survey an
 * Excel export names (ENG-6809). The Update's checks run on the draft here, so
 * the review says what the Update would refuse.
 *
 * @param exportedUpdatedAt What the first Update is made against: the file's export time when it was
 *   exported from this survey, else the survey's own `updatedAt` as read now.
 */
export const buildFormbricksFileMatch = async ({
  survey,
  hasResponses,
  exportedUpdatedAt,
  draft,
  plan,
}: {
  survey: TSurvey;
  hasResponses: boolean;
  exportedUpdatedAt: string;
  /** The fitted draft, in the file's action class ids. */
  draft: TSurveyImportFileDraft;
  plan: TFormbricksFileReferencePlan;
}): Promise<TSurveyImportMatch> => {
  const triggers = await getTriggersState({
    survey,
    draft,
    plan,
    currentActionClassIds: new Set(survey.triggers.map(({ actionClass }) => actionClass.id)),
  });

  return {
    surveyId: survey.id,
    name: survey.name,
    status: survey.status,
    updatedAt: survey.updatedAt.toISOString(),
    exportedUpdatedAt,
    triggers,
    issues: [
      ...getTargetingIssues(survey, draft),
      ...(hasResponses ? getFormbricksFileRemovals(survey.blocks, draft.blocks) : []),
    ],
    updateRefusal: getUpdateRefusal(survey, draft, hasResponses),
  };
};

/**
 * What the v3 patch would refuse in an Update of `survey` with `draft`, checked without writing: a
 * file of another survey type or default language, a changed id of a question that is no longer a
 * draft, and the patch's other document rules. Named as the Update names them, so the preview shows
 * the reasons the Update would give. The triggers are left out: they are resolved only on commit.
 */
const getUpdateRefusal = (
  survey: TSurvey,
  draft: TSurveyImportFileDraft,
  hasResponses: boolean
): InvalidParam[] => {
  const preparation = prepareV3SurveyPatchInput(survey, toUpdatePatch(withoutDistribution(draft), survey), {
    hasResponses,
  });
  if (preparation.ok) return [];
  const { invalidParams } = preparation.validation;
  // A stored survey the patch cannot read is the survey's problem, named as it is stored.
  return preparation.origin === "storedSurvey" ? invalidParams : nameFromSurvey(invalidParams, null);
};

/** The survey's row, held until the transaction ends: under read committed, later reads see it as locked. */
const lockSurvey = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  workspaceId: string
): Promise<{ status: TSurveyStatus; updatedAt: Date; archivedAt: Date | null } | null> => {
  // NO KEY UPDATE, like any UPDATE of the row: it waits for and blocks other writers of the survey —
  // a status change included — without blocking the responses and displays whose keys point at it.
  const [row] = await tx.$queryRaw<{ status: TSurveyStatus; updatedAt: Date; archivedAt: Date | null }[]>`
    SELECT status, "updated_at" AS "updatedAt", "archivedAt" FROM "Survey"
    WHERE id = ${surveyId} AND "workspaceId" = ${workspaceId} FOR NO KEY UPDATE`;
  return row ?? null;
};

/** The draft without its triggers and display settings, for an Update that keeps the survey's. */
const withoutDistribution = (draft: TSurveyImportFileDraft): TSurveyImportFileDraft => {
  const { distribution: _distribution, ...rest } = draft;
  return rest;
};

/**
 * What the v3 patch receives: the file's content keys and, when the draft still has a `distribution` —
 * which it does only when the user chose the file's triggers — its triggers alone. The v3 patch replaces
 * `distribution` whole, so it is sent with the survey's own display settings (how often and when it
 * shows, its auto-close and response limit, its show conditions) and the file's triggers. As with any
 * patch that sends `distribution`, a draft's unfinished show-condition rows are not kept.
 */
const toUpdatePatch = (draft: Record<string, unknown>, survey: TSurvey): Record<string, unknown> => {
  // The saved segment's own filters coming back keep the survey on it (`getSavedSegmentTargeting`).
  const keepsTargeting = getSavedSegmentTargeting(survey, draft) === "keep";
  const patch = Object.fromEntries(
    UPDATE_CONTENT_KEYS.filter((key) => key in draft && !(keepsTargeting && key === "targeting")).map(
      (key) => [key, draft[key]]
    )
  );
  if (Array.isArray(patch.blocks)) {
    patch.blocks = (patch.blocks as TSurvey["blocks"]).map((block) => ({
      ...block,
      elements: block.elements.map(preservePhotoOptimization),
    }));
  }
  if (!isPlainObject(draft.distribution)) return patch;
  return {
    ...patch,
    distribution: { ...surveyToV3Distribution(survey), triggers: draft.distribution.triggers },
  };
};

/**
 * The survey's hidden fields and variables with the shared ones the file brings linked to the
 * workspace's library, as the create links them; `undefined` when none links, so the patch keeps every
 * field the survey's own. The draft is read as the create body to type its fields.
 */
const linkSharedFields = async (
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    draft,
    sharedFields,
  }: {
    workspaceId: string;
    draft: TSurveyImportFileDraft;
    sharedFields: TFormbricksFileReferences["embeddedFields"];
  }
): Promise<TLinkedEmbeddedField[] | undefined> => {
  if (sharedFields.length === 0) return undefined;
  const parsed = ZV3CreateSurveyBody.safeParse(draft);
  if (!parsed.success)
    throw refuseDraft(nameFromSurvey(formatV3ZodInvalidParams(parsed.error, "data"), null));
  return linkFormbricksFileSharedFields(tx, {
    workspaceId,
    variables: parsed.data.variables,
    hiddenFields: parsed.data.hiddenFields,
    sharedFields,
  });
};

export interface TFormbricksFileUpdateBody {
  /** The reviewed survey and the file's references, as the preview returned them. */
  survey: Record<string, unknown>;
  references: Record<string, unknown>;
  /**
   * The survey's `updatedAt` the Update is made against: the file's export time, or for "Update anyway"
   * the time the review read. The survey must not have changed since.
   */
  updatedAt: string;
  triggers: TSurveyImportTriggersChoice;
}

/**
 * Update a survey from a reviewed Formbricks file import, in one transaction with the references it
 * needs. The survey is locked first, so its status and `updatedAt` are checked against the row the
 * write replaces: a survey that went live, or changed, after the review is refused, and nothing —
 * not even a reference — is written.
 *
 * @param survey The survey as the caller authorized it, for its workspace; its content is read again
 *   under the lock.
 * @throws SurveyImportUpdateActiveError — the survey is active (422).
 * @throws V3SurveyStaleError — the survey changed since `body.updatedAt` (409, with the current one).
 * @throws SurveyImportInputError — the file is not valid for this survey, naming each field (422).
 * @throws whatever the v3 patch throws, mapped by its caller like `PATCH /api/v3/surveys/{id}`.
 */
export const updateSurveyFromFormbricksFile = async ({
  survey: authorizedSurvey,
  body,
  organizationId,
  authentication,
  visibleSurveyWhere,
  requestId,
}: {
  survey: Pick<TSurvey, "id" | "workspaceId">;
  body: TFormbricksFileUpdateBody;
  organizationId: string;
  authentication: TV3Authentication;
  /** The surveys the user may name in targeting (ENG-3282). */
  visibleSurveyWhere: Prisma.SurveyWhereInput;
  requestId: string;
}): Promise<{ before: TSurvey; after: TSurvey; createdReferences: TFormbricksFileCreatedReferences }> => {
  const { id: surveyId, workspaceId } = authorizedSurvey;
  const read = readFormbricksFileUpdateContent({ survey: body.survey, references: body.references });
  const { draft } = await prepareFormbricksFileDraft({
    read,
    workspaceId,
    organizationId,
    fieldPrefix: null,
    t: null,
  });
  // Keeping the survey's triggers keeps the file's out of the plan too: no action is created for them.
  const content = body.triggers === "keep" ? withoutDistribution(draft) : draft;
  const precondition = { expectedUpdatedAt: new Date(body.updatedAt) };
  // A trigger's action the workspace lacks is created under the importer's language, as on create.
  const t = await getImporterTranslate(getSessionUserId(authentication));

  return await runInSurveyWriteTransaction(async (transaction) => {
    const { tx } = transaction;
    // The workspace's directory, then the workspace, before the survey: a directory save locks them in
    // that order and then pauses the directory's surveys, and this write locks the directory again later
    // (the file's attribute keys, its targeting). Taking the survey first could deadlock with an unlink.
    await lockWorkspaceDirectory(tx, workspaceId);
    const locked = await lockSurvey(tx, surveyId, workspaceId);
    if (!locked) throw new ResourceNotFoundError("Survey", surveyId);
    if (locked.archivedAt) throw new V3SurveyArchivedError();
    // Before the precondition: going live changes `updatedAt` too, and "Update anyway" would not help.
    if (locked.status === "inProgress") throw new SurveyImportUpdateActiveError();
    assertV3SurveyPrecondition(locked, precondition);

    const stored = await tx.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: selectSurveyWithCustomCss,
    });
    const before = transformPrismaSurvey<TSurvey>(stored);

    const plan = await planFormbricksFileReferences(tx, {
      workspaceId,
      survey: content,
      references: read.content.references,
      t,
      fieldPrefix: null,
    });
    const { actionClassIds, created } = await applyFormbricksFileReferences(tx, workspaceId, plan);
    // Typed Embedded Data links its shared fields itself, as on create; an older file through the legacy shape.
    const target = await fitFormbricksFileEmbeddedFields(tx, {
      workspaceId,
      draft: withTargetTriggers(content, actionClassIds),
    });
    const embeddedFields = Array.isArray(target.embeddedFields)
      ? undefined
      : await linkSharedFields(tx, {
          workspaceId,
          draft: target,
          sharedFields: read.content.references.embeddedFields,
        });

    try {
      const after = await patchV3Survey(before, toUpdatePatch(target, before), {
        requestId,
        organizationId,
        precondition,
        visibleSurveyWhere,
        customCssPrincipal: getV3CustomCssPrincipal(authentication),
        transaction,
        embeddedFields,
      });
      return { before, after, createdReferences: created };
    } catch (error) {
      // The patch names fields from its own body, which is the reviewed survey: named from `survey`.
      if (error instanceof V3SurveyReferenceValidationError) {
        throw refuseDraft(nameFromSurvey(error.invalidParams, null));
      }
      throw error;
    }
  });
};
