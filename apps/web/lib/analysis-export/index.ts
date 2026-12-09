import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseFilterCriteria, ZResponseFilterCriteria } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurveyUploadElementIds, resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { type TResponseCursor, whereAfterResponseCursor } from "../response/pagination";
import { toResultsResponseContact } from "../response/results-contact";
import { buildWhereClause, selectsLowQuality } from "../response/where-clause";
import { getSurvey } from "../survey/service";
import { validateInputs } from "../utils/validate";
import { getContactAttributeKeys } from "./contact-attribute-keys";
import { type TAnalysisResponse, createAnalysisRowBuilder } from "./row-builder";
import type { TAnalysisExport, TAnalysisExportInput, TAnalysisResponseFields } from "./types";
import { createUnmappedCollector } from "./unmapped-collector";

export type {
  TAnalysisCell,
  TAnalysisColumn,
  TAnalysisExport,
  TAnalysisExportInput,
  TAnalysisExportSummary,
  TAnalysisResponseFields,
  TAnalysisRow,
  TAnswerDisplay,
  TUnmappedValue,
} from "./types";
export { UNMAPPED_PREFIX } from "./types";

const DEFAULT_BATCH_SIZE = 1000;
const MAX_BATCH_SIZE = 5000;

/**
 * The response filter with Low quality handled the way the Analysis export wants it (ADR 0022): left
 * out unless the filter selects Low quality or the export asks for them (`includeLowQuality`, the
 * dialog's checkbox). Done here, not in `buildWhereClause`, because that builder also feeds Summary,
 * where Low quality responses keep counting.
 *
 * `included` is every response the export writes. `lowQualityLeftOut` is the same filter restricted
 * to Low quality, or `null` when nothing is left out (they are included).
 */
export const buildAnalysisWhere = (
  survey: TSurvey,
  filter?: TResponseFilterCriteria,
  includeLowQuality = false
): { included: Prisma.ResponseWhereInput; lowQualityLeftOut: Prisma.ResponseWhereInput | null } => {
  const base: Prisma.ResponseWhereInput = { surveyId: survey.id, ...buildWhereClause(survey, filter) };
  if (selectsLowQuality(filter) || includeLowQuality) return { included: base, lowQualityLeftOut: null };
  return {
    included: { AND: [base, { outcome: null }] },
    lowQualityLeftOut: { AND: [base, { outcome: "lowQuality" }] },
  };
};

/**
 * The Low quality responses the filter reaches, whether or not the export includes them: the dialog's "(N)".
 * `null` when the filter itself selects Low quality: the filter then decides alone (ADR 0022), so the dialog
 * has no Low quality choice to offer and leaves nothing out.
 */
export const buildLowQualityScopeWhere = (
  survey: TSurvey,
  filter?: TResponseFilterCriteria
): Prisma.ResponseWhereInput | null =>
  selectsLowQuality(filter)
    ? null
    : { AND: [{ surveyId: survey.id, ...buildWhereClause(survey, filter) }, { outcome: "lowQuality" }] };

/** Selects only what the chosen fields need: the lean shape the ticket asks for in place of `getResponses`. */
export const buildAnalysisSelect = (fields: TAnalysisResponseFields, isQuotasAllowed: boolean) =>
  ({
    id: true,
    createdAt: true,
    finished: true,
    language: true,
    outcome: true,
    data: true,
    // Read for every export: a question the respondent was not shown exports blank (ENG-6936).
    notShown: true,
    ...(fields.embeddedData || fields.metadata ? { variables: true } : {}),
    ...(fields.contactAttributes ? { contactAttributes: true } : {}),
    // `inviteId` is one of the reserved columns (ADR 0079), read off the row like the rest of the metadata.
    ...(fields.metadata ? { surveyId: true, updatedAt: true, meta: true, ttc: true, inviteId: true } : {}),
    ...(fields.tags ? { tags: { select: { tag: { select: { name: true } } } } } : {}),
    ...(fields.contact
      ? {
          contact: {
            select: {
              id: true,
              // Tells whether the workspace still reaches the contact (decision 8).
              directoryId: true,
              attributes: {
                where: { attributeKey: { key: "userId" } },
                select: { attributeKey: { select: { key: true } }, value: true },
              },
            },
          },
        }
      : {}),
    ...(fields.quotas && isQuotasAllowed
      ? {
          quotaLinks: {
            where: { status: "screenedIn" as const },
            select: { quota: { select: { name: true } } },
          },
        }
      : {}),
  }) satisfies Prisma.ResponseSelect;

/** What `buildAnalysisSelect` returns for the widest field selection; absent keys were not selected. */
type TAnalysisSelected = {
  id: string;
  createdAt: Date;
  finished: boolean;
  language: string | null;
  outcome: string | null;
  data: unknown;
  notShown: TAnalysisResponse["notShown"];
  tags?: { tag: { name: string } }[];
  contact?: {
    id: string;
    directoryId: string | null;
    attributes: { attributeKey: { key: string }; value: string }[];
  } | null;
  contactAttributes?: Record<string, unknown> | null;
  quotaLinks?: { quota: { name: string } }[];
  variables?: Record<string, string | number | boolean>;
  meta?: Record<string, unknown>;
  ttc?: Record<string, number>;
  surveyId?: string;
  updatedAt?: Date;
};

const toAnalysisResponse = (
  row: TAnalysisSelected,
  workspaceDirectoryId: string | null
): TAnalysisResponse => ({
  id: row.id,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  surveyId: row.surveyId,
  finished: row.finished,
  language: row.language,
  outcome: row.outcome,
  data: row.data as TAnalysisResponse["data"],
  notShown: row.notShown,
  variables: row.variables,
  meta: row.meta,
  ttc: row.ttc,
  tags: row.tags?.map(({ tag }) => tag.name),
  quotas: row.quotaLinks?.map(({ quota }) => quota.name),
  contactAttributes: row.contactAttributes,
  // A contact the workspace no longer reaches exports without its current userId.
  contact: row.contact ? toResultsResponseContact(row.contact, workspaceDirectoryId) : null,
});

/**
 * Opens an Analysis export: loads the survey once, counts, builds the column plan and hands back a
 * single-use row stream. Rows are read by cursor in batches (`createdAt desc, id desc`), so memory
 * stays at one batch plus the Unmapped values list, which is capped. One query per batch, none per
 * response. Throws `ResourceNotFoundError` for an unknown survey; the caller owns authorization.
 */
export const openAnalysisExport = async (input: TAnalysisExportInput): Promise<TAnalysisExport> => {
  validateInputs([input.surveyId, ZId], [input.filter, ZResponseFilterCriteria.optional()]);
  const fields = input.fields ?? {};
  const isQuotasAllowed = input.isQuotasAllowed ?? false;
  const batchSize = Math.min(Math.max(input.batchSize ?? DEFAULT_BATCH_SIZE, 1), MAX_BATCH_SIZE);

  try {
    const survey = await getSurvey(input.surveyId);
    if (!survey) throw new ResourceNotFoundError("Survey", input.surveyId);

    const where = buildAnalysisWhere(survey, input.filter, input.includeLowQuality);
    const [included, lowQualityLeftOut, contactAttributeKeys] = await Promise.all([
      prisma.response.count({ where: where.included }),
      where.lowQualityLeftOut ? prisma.response.count({ where: where.lowQualityLeftOut }) : 0,
      fields.contactAttributes ? getContactAttributeKeys(survey.workspaceId) : [],
    ]);
    // Read with each batch, not once: an export can run for a while, and a contact of a directory the
    // workspace has left meanwhile must come out as unavailable from then on. Not the request-deduped
    // `getWorkspaceContactDirectoryId`, which would keep answering with the first read.
    const readWorkspaceDirectoryId = async (): Promise<string | null> =>
      fields.contact
        ? ((
            await prisma.workspace.findUnique({
              where: { id: survey.workspaceId },
              select: { contactDirectoryId: true },
            })
          )?.contactDirectoryId ?? null)
        : null;

    const builder = createAnalysisRowBuilder({
      survey,
      answers: input.answers ?? "codes",
      multiSelect: input.multiSelect,
      fields,
      isQuotasAllowed,
      timeZone: input.timeZone,
      contactAttributeKeys,
    });
    const collector = createUnmappedCollector();
    const select = buildAnalysisSelect(fields, isQuotasAllowed);
    // File Upload and Signature answers both hold storage URLs.
    const uploadElementIds = Object.values(getSurveyUploadElementIds(survey)).flatMap((ids) => [...ids]);
    let rowCount = 0;

    async function* rows() {
      let cursor: TResponseCursor | undefined;
      while (true) {
        const [batchRows, workspaceDirectoryId] = await Promise.all([
          prisma.response.findMany({
            where: whereAfterResponseCursor(where.included, cursor),
            select,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: batchSize,
          }),
          readWorkspaceDirectoryId(),
        ]);
        const batch = batchRows as unknown as TAnalysisSelected[];

        yield batch.map((row) => {
          const response = toAnalysisResponse(row, workspaceDirectoryId);
          // File URLs resolve like the Standard export does, for the upload element answers only.
          for (const id of uploadElementIds) {
            if (response.data[id] !== undefined)
              response.data[id] = resolveStorageUrlsInObject(response.data[id]);
          }
          return builder.buildRow(response, collector.add);
        });
        rowCount += batch.length;

        const last = batch.at(-1);
        if (!last || batch.length < batchSize) return;
        cursor = { id: last.id, createdAt: last.createdAt };
      }
    }

    return {
      columns: builder.columns,
      counts: { included, lowQualityLeftOut },
      rows,
      summary: () => {
        const { unmapped, dropped } = collector.result();
        return { rowCount, unmapped, unmappedDropped: dropped };
      },
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw new DatabaseError(error.message);
    throw error;
  }
};
