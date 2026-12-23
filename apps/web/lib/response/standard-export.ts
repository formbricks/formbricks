import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { getIngestedEmbeddedFields } from "@formbricks/types/embedded-data-resolver";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseFilterCriteria, ZResponseFilterCriteria } from "@formbricks/types/responses";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { getOrganizationIdFromWorkspaceId } from "@/modules/survey/lib/organization";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";
import { getOrganization } from "../organization/service";
import { getSurvey } from "../survey/service";
import { throwIfCancelled } from "../utils/export-cancelled";
import { validateInputs } from "../utils/validate";
import { responseBatches, whereAfterResponseCursor } from "./pagination";
import { getResponses } from "./response-reads";
import { standardColumnGroups, standardHeaders } from "./standard-columns";
import { addContactAttributeKeys, extractSurveyDetails, getResponsesJson } from "./utils";
import { buildWhereClause } from "./where-clause";

/** Responses read per query for the rows. The file is written a batch at a time, so this is its memory. */
const ROW_BATCH_SIZE = 1000;
/** Contact attributes are small next to a response, so the pass over them reads more rows per query. */
const ATTRIBUTE_BATCH_SIZE = 5000;

/** The id of the Include columns entry that holds the `person.*` columns (see `standardColumnGroups`). */
const PERSON_GROUP_ID = "person";

/** One batch of the file's rows, each keyed by column header; the writers read them by `headers`. */
export type TStandardRows = Record<string, string | number>[];

export type TStandardExport = {
  /** The header row, in file order, with the switched-off Include columns left out. */
  headers: string[];
  /** The responses there were when the export opened, so a limit of the file format can be checked before it is started. A filter on a field that changes while the export runs can make the rows differ from it. */
  responseCount: number;
  /** The rows, read as the caller pulls them: one batch in memory at a time. Single use. */
  rows: () => AsyncGenerator<TStandardRows>;
};

/** The file would hold more responses than the format allows; nothing has been read but the count. */
export class StandardExportTooLargeError extends Error {
  constructor(
    readonly responseCount: number,
    readonly maxResponses: number
  ) {
    super(`The export has ${responseCount} responses, at most ${maxResponses} fit`);
    this.name = "StandardExportTooLargeError";
  }
}

const newestFirst = { createdAt: "desc" } as const;

/** Responses dated after the moment of opening that are kept by id; more than this and the bound is the newest. */
const MAX_KEPT_FUTURE_DATED = 1000;

/**
 * The condition that fixes the set of responses `where` matches to the ones there are now, so that a read
 * in several passes (the count, the attribute keys, the rows) sees one set: a response created meanwhile
 * is in none of them and cannot bring a `person.*` key the header row was settled without.
 *
 * Responses are told apart by the time they were created, taken from the data and not the clock alone (so
 * a skewed clock on the exporting server does not matter, though one on the server that wrote a response
 * may let it in, like a backdated import):
 * everything up to the newest response dated no later than now. A response dated later than now (imports,
 * clients running ahead) is already there, so it is kept by its id, and a response created from here on,
 * whatever it is dated, is neither. If more than `MAX_KEPT_FUTURE_DATED` are dated ahead, the bound is the
 * newest response of all instead, and a response created meanwhile may then be in the file.
 */
const fixedSetOf = async (
  where: Prisma.ResponseWhereInput,
  signal?: AbortSignal
): Promise<Prisma.ResponseWhereInput> => {
  const openedAt = new Date();
  const [ahead, newestUpToNow] = await Promise.all([
    prisma.response.findMany({
      where: { AND: [where, { createdAt: { gt: openedAt } }] },
      select: { id: true },
      take: MAX_KEPT_FUTURE_DATED + 1,
    }),
    prisma.response.findFirst({
      where: { AND: [where, { createdAt: { lte: openedAt } }] },
      orderBy: newestFirst,
      select: { createdAt: true },
    }),
  ]);

  // No matching response up to now: an end date at the epoch keeps it that way, whatever arrives next.
  const upToNow = { createdAt: { lte: newestUpToNow?.createdAt ?? new Date(0) } };
  if (ahead.length === 0) return upToNow;
  if (ahead.length <= MAX_KEPT_FUTURE_DATED) {
    return { OR: [upToNow, { id: { in: ahead.map((response) => response.id) } }] };
  }

  throwIfCancelled(signal);
  const newest = await prisma.response.findFirst({
    where,
    orderBy: newestFirst,
    select: { createdAt: true },
  });
  return { createdAt: { lte: newest?.createdAt ?? new Date(0) } };
};

/**
 * Opens the Standard export: settles the header row, then hands back the rows to be read a batch at a time.
 *
 * The header cannot be written before the rows are read, because the `person.*` columns are the contact
 * attribute keys of the matching responses and the labels of hidden fields are told apart from those same
 * keys. So the export first reads just the attributes of every matching response (a pass of its own, with
 * only their keys kept), and only then starts on the rows. Both passes, and the count, read the set of
 * responses there is when the export is opened (`fixedSetOf`), so a response created meanwhile is in none
 * of them and cannot bring a `person.*` key the header row was settled without. (A backdated import
 * landing meanwhile still can; its keys are then left out of its row.)
 *
 * `maxResponses` refuses a file the format cannot hold (`StandardExportTooLargeError`) as soon as the count
 * is known, before the pass over the attributes.
 *
 * Filters on what changes while the export runs (`finished`, tags) are applied by each pass, so the rows can
 * differ from `responseCount` and the header in both directions: a response that comes to match meanwhile is
 * in the rows, with the columns settled without its contact attribute keys (its cell for such a key is left
 * out); one that stops matching leaves a `person.*` column that no row fills.
 * Every row batch filters and writes with the survey as it was when the export opened, the one the header row
 * was settled from, so an edit made meanwhile changes neither. A survey deleted meanwhile takes its responses
 * with it, which ends the rows early; the warning below fires for that case.
 *
 * `signal` stops the reading, as in the Analysis export: an aborted request throws
 * `ExportCancelledError` before the next query.
 */
export const openStandardExport = async ({
  surveyId,
  filterCriteria,
  excludedColumns = [],
  maxResponses,
  signal,
}: {
  surveyId: string;
  filterCriteria?: TResponseFilterCriteria;
  /** Include columns groups switched off in the Export modal. None: every column. */
  excludedColumns?: readonly string[];
  maxResponses?: number;
  signal?: AbortSignal;
}): Promise<TStandardExport> => {
  validateInputs([surveyId, ZId], [filterCriteria, ZResponseFilterCriteria.optional()]);
  try {
    throwIfCancelled(signal);
    const survey = await getSurvey(surveyId);
    if (!survey) {
      throw new ResourceNotFoundError("Survey", surveyId);
    }

    // The file is the responses there are now. `getResponses` reads them within this set too.
    const matching: Prisma.ResponseWhereInput = { surveyId, ...buildWhereClause(survey, filterCriteria) };
    throwIfCancelled(signal);
    const within = await fixedSetOf(matching, signal);
    const where: Prisma.ResponseWhereInput = { AND: [matching, within] };

    throwIfCancelled(signal);
    const organizationId = await getOrganizationIdFromWorkspaceId(survey.workspaceId);
    if (!organizationId) {
      throw new ResourceNotFoundError("Organization", null);
    }

    throwIfCancelled(signal);
    const [organizationBilling, organization, isQuotasAllowed, responseCount] = await Promise.all([
      getOrganizationBilling(organizationId),
      getOrganization(organizationId),
      getIsQuotasEnabled(organizationId),
      prisma.response.count({ where }),
    ]);
    if (!organizationBilling) {
      throw new ResourceNotFoundError("OrganizationBilling", organizationId);
    }
    if (maxResponses !== undefined && responseCount > maxResponses) {
      throw new StandardExportTooLargeError(responseCount, maxResponses);
    }

    // The pass checks the signal before each of its queries, so none is needed before it.
    const userAttributes = await readContactAttributeKeys({
      where,
      // Switched off, the person columns are not in the file, and the keys matter only to a hidden field
      // whose name could be taken for one of them.
      needed:
        !excludedColumns.includes(PERSON_GROUP_ID) ||
        getIngestedEmbeddedFields(survey).some(({ field }) => field.name.startsWith("person.")),
      signal,
    });

    const {
      metaDataFields,
      elements,
      hiddenFields,
      variables,
      userAttributes: attributeColumns,
    } = extractSurveyDetails(survey, userAttributes);
    const headers = standardHeaders(
      standardColumnGroups({
        survey,
        details: { metaDataFields, elements, hiddenFields, variables, userAttributes: attributeColumns },
        isQuotasAllowed,
      }),
      excludedColumns
    );
    const timeZone = organization?.displayTimeZone ?? "UTC";

    const rows = async function* (): AsyncGenerator<TStandardRows> {
      let written = 0;
      const batches = responseBatches(
        (cursor) =>
          // A contact the workspace no longer reaches exports without its current userId (decision 8).
          getResponses(surveyId, ROW_BATCH_SIZE, 0, filterCriteria, cursor, {
            withContactAvailability: true,
            withInviteId: true,
            within,
            // The survey the header row was settled from, not a fresh read per batch (ENG-3802).
            survey,
          }),
        ROW_BATCH_SIZE,
        signal
      );
      for await (const batch of batches) {
        const resolved = batch.map((r) => ({ ...r, data: resolveStorageUrlsInObject(r.data) }));
        yield getResponsesJson(
          survey,
          resolved,
          elements,
          attributeColumns,
          isQuotasAllowed,
          timeZone,
          written + 1
        );
        written += batch.length;
      }

      // A filter on a field that changes while the export runs can make the file differ from what was
      // counted (see above). It cannot be undone once the header is out, so say so, with no response data.
      if (written !== responseCount) {
        logger.warn(
          { component: "export", surveyId, responseCount, written },
          "Standard export wrote a different number of rows than it counted: the matching responses changed while it ran"
        );
      }
    };

    return { headers, responseCount, rows };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * Every contact attribute key the matching responses carry, in the order a read of them finds them: the
 * `person.*` columns, in the order they have always had. Only the attributes are read, a batch at a time,
 * and only the keys are kept.
 */
const readContactAttributeKeys = async ({
  where,
  needed,
  signal,
}: {
  where: Prisma.ResponseWhereInput;
  needed: boolean;
  signal?: AbortSignal;
}): Promise<string[]> => {
  if (!needed) return [];

  const keys = new Set<string>();
  const batches = responseBatches(
    (cursor) =>
      prisma.response.findMany({
        where: whereAfterResponseCursor(where, cursor),
        select: { id: true, createdAt: true, contactAttributes: true },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: ATTRIBUTE_BATCH_SIZE,
      }),
    ATTRIBUTE_BATCH_SIZE,
    signal
  );
  for await (const batch of batches) addContactAttributeKeys(keys, batch);
  return [...keys];
};
