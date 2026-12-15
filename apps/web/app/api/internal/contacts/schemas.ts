import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { ATTRIBUTE_KEY_MAX_LENGTH } from "@/app/api/internal/contact-attribute-keys/schemas";
import { ZStoredText } from "@/app/api/internal/lib/stored-text";
import { MAX_CURSOR_LENGTH } from "@/app/api/v3/lib/keyset-cursor";
import { MAX_CONTACT_ATTRIBUTES_PER_REQUEST } from "@/lib/constants";
import { ZCreatedAtOrder } from "@/lib/utils/created-at-keyset";
import {
  ZContactCSVAttributeMap,
  ZContactCSVDuplicateAction,
  ZContactCSVRecords,
} from "@/modules/ee/contacts/types/contact";

/**
 * Longest attribute value an edit may set. Far above any value the contact page shows, and generous
 * enough that a value stored through another path (the SDK, a CSV import) never blocks saving the form,
 * which sends every attribute back.
 */
export const CONTACT_ATTRIBUTE_VALUE_MAX_LENGTH = 65_536;

export const ZContactParams = z.object({ contactId: ZId }).strict();

/**
 * The workspace a contact write acts from: the page's, authorized. A contact belongs to a contact directory
 * several workspaces may share, and its own `workspaceId` only records where it was created, so the caller
 * names the workspace and the contact must be in that workspace's directory.
 */
export const ZContactWorkspaceQuery = z.object({ workspaceId: ZId }).strict();

/**
 * `PUT /api/internal/contacts/{contactId}/attributes` body: every attribute the contact keeps, by key (the
 * form sends them all; one left out is removed). The values `ZContactAttributesInput` takes, bounded: at most
 * `MAX_CONTACT_ATTRIBUTES_PER_REQUEST` keys, each a key the attributes page can hold.
 */
export const ZContactAttributesBody = z
  .object({
    attributes: z
      .record(
        z.string().max(ATTRIBUTE_KEY_MAX_LENGTH),
        z.union([ZStoredText(CONTACT_ATTRIBUTE_VALUE_MAX_LENGTH), z.number(), z.boolean()])
      )
      .refine((attributes) => Object.keys(attributes).length <= MAX_CONTACT_ATTRIBUTES_PER_REQUEST, {
        error: `A contact may be saved with at most ${MAX_CONTACT_ATTRIBUTES_PER_REQUEST} attributes`,
      }),
  })
  .strict();

export type TContactAttributesBody = z.infer<typeof ZContactAttributesBody>;

/**
 * `POST /api/internal/contacts/{contactId}/personal-links` body: the survey the link opens, and how many
 * days it stays valid (none: it doesn't expire).
 */
export const ZContactPersonalLinkBody = z
  .object({
    surveyId: ZId,
    // Whole days; the cap (a century) only bounds the token's lifetime.
    expirationDays: z.number().int().min(1).max(36_500).optional(),
  })
  .strict();

export type TContactPersonalLinkBody = z.infer<typeof ZContactPersonalLinkBody>;

/** The workspace a CSV import goes into: the query's, authorized, never the body's. */
export const ZContactImportQuery = z.object({ workspaceId: ZId }).strict();

/**
 * `POST /api/internal/contacts/imports` body: the CSV's records with their columns renamed to attribute keys,
 * what to do with a contact whose identity value exists, and the dialog's column-to-attribute map. The record
 * and map schemas carry the import's caps (`modules/ee/contacts/lib/csv-import-limits.ts`): records, columns,
 * key and value lengths, no NUL; no attribute mapped twice. The identity column (the directory's matching
 * key: email or userId) and repeated identity values or userIds are checked once the directory is known.
 */
export const ZContactImportBody = z
  .object({
    csvData: ZContactCSVRecords,
    duplicateContactsAction: ZContactCSVDuplicateAction,
    attributeMap: ZContactCSVAttributeMap,
  })
  .strict();

export type TContactImportBody = z.infer<typeof ZContactImportBody>;

/**
 * `GET /api/internal/contacts/{contactId}/activity` query: the workspace the page acts from, which end of
 * the timeline it starts from (`desc`, newest first, by default) and the cursor of the page before.
 */
export const ZContactActivityQuery = z
  .object({
    workspaceId: ZId,
    order: ZCreatedAtOrder.default("desc"),
    cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
  })
  .strict();

export type TContactActivityQuery = z.infer<typeof ZContactActivityQuery>;
