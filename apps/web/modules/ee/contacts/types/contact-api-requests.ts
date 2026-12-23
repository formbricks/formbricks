// Contact request and response bodies of the v2 management API (single create, bulk upload), and the
// identity-value rule the v3 contact writes share with them.
import { z } from "zod";
import {
  CONTACT_IDENTITY_ATTRIBUTE_KEYS,
  getContactIdentityAttributeLengthIssue,
} from "@formbricks/types/contact-attribute";
import {
  refineWorkspaceIdOrAlias,
  workspaceIdOrAliasFields,
  workspaceIdOrAliasOpenApiMeta,
} from "@/modules/api/v2/types/workspace-id-alias";
import type { TContactDirectoryMatchingKey } from "@/modules/ee/contacts/directories/types";
import { identityKeyLabel } from "./contact";

export const ZContactBulkUploadAttribute = z.object({
  attributeKey: z.object({
    key: z.string(),
    name: z.string(),
  }),
  value: z.string(),
});

export const ZContactBulkUploadContact = z.object({
  attributes: z.array(ZContactBulkUploadAttribute),
});

export type TContactBulkUploadContact = z.infer<typeof ZContactBulkUploadContact>;

// Helper functions for common validation logic
export const validateIdentityAttribute = (
  attributes: z.infer<typeof ZContactBulkUploadAttribute>[],
  ctx: z.RefinementCtx,
  identityKey: TContactDirectoryMatchingKey,
  contactIndex?: number
): { identityAttr?: z.infer<typeof ZContactBulkUploadAttribute>; isValid: boolean } => {
  const identityAttr = attributes.find((attr) => attr.attributeKey.key === identityKey);
  const indexSuffix = contactIndex !== undefined ? ` for contact at index ${contactIndex}` : "";

  if (!identityAttr?.value) {
    ctx.addIssue({
      code: "custom",
      message: `${identityKeyLabel(identityKey)} attribute is required${indexSuffix}`,
    });
    return { isValid: false };
  }

  if (identityKey === "email" && !z.email().safeParse(identityAttr.value).success) {
    ctx.addIssue({
      code: "custom",
      message: `Invalid email format${indexSuffix}`,
    });
    return { identityAttr, isValid: false };
  }

  return { identityAttr, isValid: true };
};

export const validateUniqueAttributeKeys = (
  attributes: z.infer<typeof ZContactBulkUploadAttribute>[],
  ctx: z.RefinementCtx,
  contactIndex?: number
) => {
  const keyOccurrences = new Map<string, number>();
  const duplicateKeys: string[] = [];

  attributes.forEach((attr) => {
    const key = attr.attributeKey.key;
    const count = (keyOccurrences.get(key) ?? 0) + 1;
    keyOccurrences.set(key, count);

    // If this is the second occurrence, add to duplicates
    if (count === 2) {
      duplicateKeys.push(key);
    }
  });

  if (duplicateKeys.length > 0) {
    const indexSuffix = contactIndex !== undefined ? ` for contact at index ${contactIndex}` : "";
    ctx.addIssue({
      code: "custom",
      message: `Duplicate attribute keys found${indexSuffix}. Please ensure each attribute key is unique`,
      params: {
        duplicateKeys,
        ...(contactIndex !== undefined && { contactIndex }),
      },
    });
  }
};

/** The key, besides the matching key, that only one contact of a directory holds. */
export const getUniqueValueKey = (identityKey: TContactDirectoryMatchingKey): TContactDirectoryMatchingKey =>
  identityKey === "email" ? "userId" : "email";

// The `meta` key that lists a repeated email or userId; `duplicateEmails` predates directories.
const DUPLICATE_IDENTITY_VALUES_PARAM: Record<TContactDirectoryMatchingKey, string> = {
  email: "duplicateEmails",
  userId: "duplicateUserIds",
};

const buildContactBulkUploadRequestSchema = (identityKey: TContactDirectoryMatchingKey | null) =>
  z
    .object({
      ...workspaceIdOrAliasFields,
      contacts: z
        .array(ZContactBulkUploadContact)
        .max(250, {
          error: "Maximum 250 contacts allowed at a time.",
        })
        .superRefine((contacts, ctx) => {
          // Track all data in a single pass
          const seenIdentityValues = new Set<string>();
          const duplicateIdentityValues = new Set<string>();
          // Without a directory yet, userId is checked, as before directories.
          const otherUniqueKey = getUniqueValueKey(identityKey ?? "email");
          const seenOtherValues = new Set<string>();
          const duplicateOtherValues = new Set<string>();

          // Process each contact in a single pass
          contacts.forEach((contact, idx) => {
            // 1. Check the identity attribute's existence and validity
            if (identityKey) {
              const { identityAttr, isValid } = validateIdentityAttribute(
                contact.attributes,
                ctx,
                identityKey,
                idx
              );

              if (isValid && identityAttr) {
                if (seenIdentityValues.has(identityAttr.value)) {
                  duplicateIdentityValues.add(identityAttr.value);
                } else {
                  seenIdentityValues.add(identityAttr.value);
                }
              }
            }

            // 2. Check for duplicates of the other unique key
            const otherAttr = contact.attributes.find((attr) => attr.attributeKey.key === otherUniqueKey);
            if (otherAttr?.value) {
              if (seenOtherValues.has(otherAttr.value)) {
                duplicateOtherValues.add(otherAttr.value);
              } else {
                seenOtherValues.add(otherAttr.value);
              }
            }

            // 3. Check for duplicate attribute keys within the same contact using helper function
            validateUniqueAttributeKeys(contact.attributes, ctx, idx);
          });

          // Report all validation issues after the single pass
          if (identityKey && duplicateIdentityValues.size > 0) {
            ctx.addIssue({
              code: "custom",
              message: `Duplicate ${identityKey}s found in the records, please ensure each ${identityKey} is unique.`,
              params: {
                [DUPLICATE_IDENTITY_VALUES_PARAM[identityKey]]: Array.from(duplicateIdentityValues),
              },
            });
          }

          if (duplicateOtherValues.size > 0) {
            ctx.addIssue({
              code: "custom",
              message: `Duplicate ${otherUniqueKey}s found in the records, please ensure each ${otherUniqueKey} is unique.`,
              params: {
                [DUPLICATE_IDENTITY_VALUES_PARAM[otherUniqueKey]]: Array.from(duplicateOtherValues),
              },
            });
          }
        }),
    })
    .superRefine(refineWorkspaceIdOrAlias)
    .meta(workspaceIdOrAliasOpenApiMeta);

/** The bulk route's body. The identity attribute is checked once the workspace's directory is known. */
export const ZContactBulkUploadRequest = buildContactBulkUploadRequestSchema(null);

/** A bulk request for a directory: each contact has its identity attribute, valid and unique. */
export const getContactBulkUploadRequestSchema = (identityKey: TContactDirectoryMatchingKey) =>
  buildContactBulkUploadRequestSchema(identityKey);

export type TContactBulkUploadRequest = z.infer<typeof ZContactBulkUploadRequest>;

export type TContactBulkUploadResponseBase = {
  status: "success" | "error";
  message: string;
};

export type TContactBulkUploadResponseError = TContactBulkUploadResponseBase & {
  status: "error";
  message: string;
  errors: Record<string, string>[];
};

export type TContactBulkUploadResponseSuccess = TContactBulkUploadResponseBase & {
  processed: number;
  failed: number;
};

/**
 * Why one of the identity attributes (`userId`, `email`) in `attributes` is too long, or null (ENG-1744).
 * A custom value over the cap is let through: the write stores it truncated.
 */
const identityLengthIssueOf = (attributes: Record<string, unknown>): string | null => {
  for (const key of CONTACT_IDENTITY_ATTRIBUTE_KEYS) {
    const issue = getContactIdentityAttributeLengthIssue(key, attributes[key]);
    if (issue) return issue;
  }
  return null;
};

// Schema for single contact creation - simplified with flat attributes. An identity over the cap is refused,
// never truncated (ENG-1744).
const ZContactCreateAttributes = z.record(z.string(), z.string()).superRefine((attributes, ctx) => {
  const lengthIssue = identityLengthIssueOf(attributes);
  if (lengthIssue) ctx.addIssue({ code: "custom", message: lengthIssue });
});

/** The create route's body. The identity attribute is checked once the workspace's directory is known. */
export const ZContactCreateRequest = z
  .object({
    ...workspaceIdOrAliasFields,
    attributes: ZContactCreateAttributes,
  })
  .superRefine(refineWorkspaceIdOrAlias)
  .meta(workspaceIdOrAliasOpenApiMeta);

/**
 * Why a value can't be a contact's matching-key (identity) value, or null when it can: it is required
 * and non-empty, and a valid email in an email directory. The one rule the v2 and v3 contact writes share.
 */
export const getContactIdentityValueIssue = (
  identityKey: TContactDirectoryMatchingKey,
  value: unknown
): string | null => {
  if (value === undefined || value === null || value === "") {
    return `${identityKeyLabel(identityKey)} attribute is required`;
  }
  if (identityKey === "email" && (typeof value !== "string" || !z.email().safeParse(value).success)) {
    return "Invalid email format";
  }
  return null;
};

/** A create request for a directory: the identity attribute is present, and a valid email for an email directory. */
export const getContactCreateRequestSchema = (identityKey: TContactDirectoryMatchingKey) =>
  ZContactCreateRequest.safeExtend({
    attributes: ZContactCreateAttributes.superRefine((attributes, ctx) => {
      const issue = getContactIdentityValueIssue(identityKey, attributes[identityKey]);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    }),
  });

export type TContactCreateRequest = z.infer<typeof ZContactCreateRequest>;

// Type for contact response with flattened attributes
export const ZContactResponse = z.object({
  id: z.cuid2(),
  createdAt: z.date(),
  workspaceId: z.cuid2(),
  attributes: z.record(z.string(), z.string()),
});

export type TContactResponse = z.infer<typeof ZContactResponse>;
