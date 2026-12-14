import "server-only";
import { Prisma } from "@formbricks/database/prisma";
import { ZId, ZString } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponse, TResponseFilterCriteria, ZResponseFilterCriteria } from "@formbricks/types/responses";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { getOrganizationIdFromWorkspaceId } from "@/modules/survey/lib/organization";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";
import { getOrganization } from "../organization/service";
import { getSurvey } from "../survey/service";
import { convertToCsv, convertToXlsxBuffer } from "../utils/file-conversion";
import { validateInputs } from "../utils/validate";
import { TResponseCursor } from "./pagination";
import { getResponses } from "./response-reads";
import { standardColumnGroups, standardHeaders } from "./standard-columns";
import { extractSurveyDetails, getResponsesFileName, getResponsesJson } from "./utils";

export const getResponseDownloadFile = async (
  surveyId: string,
  format: "csv" | "xlsx",
  filterCriteria?: TResponseFilterCriteria,
  /** Include columns groups switched off in the Export modal. None: today's file, every column. */
  excludedColumns: readonly string[] = []
): Promise<{ fileContents: string; fileName: string }> => {
  validateInputs([surveyId, ZId], [format, ZString], [filterCriteria, ZResponseFilterCriteria.optional()]);
  try {
    const survey = await getSurvey(surveyId);

    if (!survey) {
      throw new ResourceNotFoundError("Survey", surveyId);
    }

    const batchSize = 3000;

    // Use cursor-based pagination instead of count + offset to avoid expensive queries
    const responses: TResponse[] = [];
    let cursor: TResponseCursor | undefined = undefined;
    let hasMore = true;

    while (hasMore) {
      // A contact the workspace no longer reaches exports without its current userId (decision 8).
      const batch = await getResponses(surveyId, batchSize, 0, filterCriteria, cursor, {
        withContactAvailability: true,
        withInviteId: true,
      });
      responses.push(...batch);

      const lastResponse = batch.at(-1);
      if (!lastResponse || batch.length < batchSize) {
        hasMore = false;
      } else {
        cursor = { id: lastResponse.id, createdAt: lastResponse.createdAt };
      }
    }

    const { metaDataFields, elements, hiddenFields, variables, userAttributes } = extractSurveyDetails(
      survey,
      responses
    );

    const organizationId = await getOrganizationIdFromWorkspaceId(survey.workspaceId);
    if (!organizationId) {
      throw new ResourceNotFoundError("Organization", null);
    }

    const [organizationBilling, organization] = await Promise.all([
      getOrganizationBilling(organizationId),
      getOrganization(organizationId),
    ]);

    if (!organizationBilling) {
      throw new ResourceNotFoundError("OrganizationBilling", organizationId);
    }
    const isQuotasAllowed = await getIsQuotasEnabled(organizationId);

    const headers = standardHeaders(
      standardColumnGroups({
        survey,
        details: { metaDataFields, elements, hiddenFields, variables, userAttributes },
        isQuotasAllowed,
      }),
      excludedColumns
    );

    const resolvedResponses = responses.map((r) => ({ ...r, data: resolveStorageUrlsInObject(r.data) }));
    const jsonData = getResponsesJson(
      survey,
      resolvedResponses,
      elements,
      userAttributes,
      isQuotasAllowed,
      organization?.displayTimeZone ?? "UTC"
    );

    const fileName = getResponsesFileName(survey?.name || "", format);
    let fileContents: string;

    if (format === "xlsx") {
      const buffer = convertToXlsxBuffer(headers, jsonData);
      fileContents = buffer.toString("base64");
    } else {
      fileContents = await convertToCsv(headers, jsonData);
    }

    return {
      fileContents,
      fileName,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
