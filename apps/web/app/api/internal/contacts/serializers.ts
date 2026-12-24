import type { TContactAttributeDataType } from "@formbricks/types/contact-attribute-key";
import type { TResponseCardResource } from "@/app/api/internal/responses/serializers";
import { serializeResponseCard } from "@/app/api/internal/responses/serializers";
import type { TContactActivityPage } from "@/modules/ee/contacts/[contactId]/lib/activity-page";
import type { TCreateContactsFromCSVResult } from "@/modules/ee/contacts/lib/contacts-csv-upload";

/**
 * The outcome of saving a contact's attributes: what the save could not take as sent, or the keys it created,
 * as codes the edit dialog translates. Empty when everything was saved as sent.
 */
export type TContactAttributesResource = {
  contactId: string;
  messages: { code: string; params: Record<string, string> }[];
};

/** A personal link to a survey for one contact. */
export type TContactPersonalLinkResource = {
  surveyUrl: string;
};

/**
 * The outcome of a CSV import: the contacts it created or updated (ids only; skipped duplicates are left
 * out), or, when nothing was written, the columns whose values don't fit their existing attribute's type.
 */
export type TContactImportResource =
  | {
      contacts: { id: string }[];
      /** Records that matched several contacts of the directory and updated one of them (decision 5). */
      multiMatchCount: number;
      /** Records imported without their email or userId, because another contact already holds it. */
      leftOutCounts: { email: number; userId: number };
    }
  | {
      validationErrors: { key: string; dataType: TContactAttributeDataType; invalidValues: string[] }[];
    };

export const serializeContactImport = (result: TCreateContactsFromCSVResult): TContactImportResource =>
  "contacts" in result
    ? {
        contacts: result.contacts.map(({ id }) => ({ id })),
        multiMatchCount: result.multiMatchCount,
        leftOutCounts: result.leftOutCounts,
      }
    : {
        validationErrors: result.validationErrors.map(({ key, dataType, invalidValues }) => ({
          key,
          dataType,
          invalidValues,
        })),
      };

/**
 * One page of a contact's activity timeline: its responses as the response card renders them, its displays,
 * the surveys they reference, which of those the viewer may change, and the cursor of the next page (`null`: none). Timestamps travel as ISO
 * strings; the surveys go as the page loaded them, and the client revives their dates.
 */
export type TContactActivityPageResource = {
  responses: TResponseCardResource[];
  displays: { id: string; createdAt: string; surveyId: string }[];
  surveys: unknown[];
  writableSurveyIds: string[];
  nextCursor: string | null;
};

export const serializeContactActivityPage = (page: TContactActivityPage): TContactActivityPageResource => ({
  responses: page.responses.map(serializeResponseCard),
  displays: page.displays.map(({ id, createdAt, surveyId }) => ({
    id,
    createdAt: createdAt.toISOString(),
    surveyId,
  })),
  surveys: page.surveys,
  writableSurveyIds: page.writableSurveyIds,
  nextCursor: page.nextCursor,
});
