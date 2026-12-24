import type { TContactAttributesInput } from "@formbricks/types/contact-attribute";
import type { TContactImportBody } from "@/app/api/internal/contacts/schemas";
import type {
  TContactActivityPageResource,
  TContactAttributesResource,
  TContactImportResource,
  TContactPersonalLinkResource,
} from "@/app/api/internal/contacts/serializers";
import type { TCreatedAtOrder } from "@/lib/utils/created-at-keyset";
import { reviveResponse } from "@/modules/analysis/components/SingleResponseCard/lib/api-client";
import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import type { TContactActivityPage } from "@/modules/ee/contacts/[contactId]/lib/activity-page";
import { reviveSurveyDates } from "@/modules/survey/editor/lib/survey-json";

const contactPath = (contactId: string) => `/api/internal/contacts/${encodeURIComponent(contactId)}`;

/**
 * Delete a contact of the workspace's contact directory. The workspace is the page's: a contact's own
 * `workspaceId` only records where it was created.
 */
export const deleteContact = (contactId: string, workspaceId: string) =>
  sendApiRequest<void>(buildApiUrl(contactPath(contactId), { workspaceId }), { method: "DELETE" });

/**
 * Replace a contact's attributes with the ones sent; one left out is removed. Answers what the save could
 * not take as sent, as codes to translate.
 */
export const updateContactAttributes = (
  contactId: string,
  workspaceId: string,
  attributes: TContactAttributesInput
) =>
  sendApiRequest<TContactAttributesResource>(
    buildApiUrl(`${contactPath(contactId)}/attributes`, { workspaceId }),
    {
      method: "PUT",
      body: { attributes },
    }
  );

/** A personal link to a survey for the contact. */
export const createContactPersonalLink = (contactId: string, surveyId: string) =>
  sendApiRequest<TContactPersonalLinkResource>(`${contactPath(contactId)}/personal-links`, {
    method: "POST",
    body: { surveyId },
  });

/**
 * Import contacts from a CSV into the workspace. Answers the contacts written, or the columns whose values
 * don't fit their attribute's type (nothing written). No timeout: an import of thousands of records takes a
 * while, and the server finishes it either way.
 */
export const importContacts = (workspaceId: string, body: TContactImportBody) =>
  sendApiRequest<TContactImportResource>(buildApiUrl("/api/internal/contacts/imports", { workspaceId }), {
    method: "POST",
    body,
    timeoutMs: null,
  });

/**
 * A page of the contact page's activity timeline after `cursor`, in `order`, with its dates revived, so the
 * cards get the types the page rendered its first page with.
 */
export const listContactActivity = async ({
  contactId,
  workspaceId,
  order,
  cursor,
  signal,
}: {
  contactId: string;
  workspaceId: string;
  order: TCreatedAtOrder;
  cursor: string | null;
  signal?: AbortSignal;
}): Promise<TContactActivityPage> => {
  const page = await getApiData<TContactActivityPageResource>(
    buildApiUrl(`${contactPath(contactId)}/activity`, { workspaceId, order, cursor }),
    { signal }
  );
  return {
    responses: page.responses.map(reviveResponse),
    displays: page.displays.map((display) => ({ ...display, createdAt: new Date(display.createdAt) })),
    surveys: page.surveys.map((survey) => reviveSurveyDates(survey)),
    writableSurveyIds: page.writableSurveyIds,
    nextCursor: page.nextCursor,
  };
};
