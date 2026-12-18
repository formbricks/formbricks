import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { ZId, ZString } from "@formbricks/types/common";
import {
  TContactAttributes,
  TContactAttributesInput,
  ZContactAttributesInput,
  getContactIdentityAttributeLengthIssue,
  isContactAttributeValueTooLong,
} from "@formbricks/types/contact-attribute";
import { ResourceNotFoundError, ValidationError } from "@formbricks/types/errors";
import { isSafeIdentifier } from "@formbricks/types/safe-identifier";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { NULL_BYTE_REASON, hasNullByte } from "@/lib/utils/postgres-text";
import { validateInputs } from "@/lib/utils/validate";
import {
  getReservedFutureDefaultAttributeKeyIssue,
  isReservedFutureDefaultAttributeKey,
} from "@/modules/ee/contacts/lib/attribute-key-policy";
import { TAttributeUpdateMessage } from "@/modules/ee/contacts/lib/attribute-messages";
import {
  TDirectoryAttributeKey,
  getContactAttributeKeysOfDirectory,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  type TNewAttributeWrite,
  createAttributeKeysAndValues,
  splitAttributesByKey,
  upsertExistingAttributes,
} from "@/modules/ee/contacts/lib/contact-attribute-writes";
import {
  getContactAttributes,
  hasEmailAttribute,
  hasUserIdAttribute,
} from "@/modules/ee/contacts/lib/contact-attributes";
import { requireWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { createIdentifyAttributeWriter } from "@/modules/ee/contacts/lib/identify-attribute-writes";
import {
  TStoredContactAttribute,
  selectChangedWrites,
  toContactAttributes,
} from "@/modules/ee/contacts/lib/stored-attributes";

// Default/system attributes that should not be deleted even if missing from payload
const DEFAULT_ATTRIBUTES = new Set(["email", "userId", "firstName", "lastName"]);

const deleteAttributes = async (
  contactId: string,
  currentAttributes: TContactAttributesInput,
  submittedAttributes: TContactAttributesInput,
  contactAttributeKeys: TDirectoryAttributeKey[]
): Promise<{ success: boolean }> => {
  const contactAttributeKeyMap = new Map(contactAttributeKeys.map((ack) => [ack.key, ack]));

  // Determine which attributes should be deleted (exist in DB but not in payload, and not default attributes)
  const submittedKeys = new Set(Object.keys(submittedAttributes));
  const currentKeys = new Set(Object.keys(currentAttributes));
  const keysToDelete = Array.from(currentKeys).filter(
    (key) => !submittedKeys.has(key) && !DEFAULT_ATTRIBUTES.has(key)
  );

  // Get attribute key IDs for deletion
  const attributeKeyIdsToDelete = keysToDelete
    .map((key) => contactAttributeKeyMap.get(key)?.id)
    .filter((id): id is string => !!id);

  // Delete attributes that were removed from the form (but not default attributes)
  if (attributeKeyIdsToDelete.length > 0) {
    await prisma.contactAttribute.deleteMany({
      where: {
        contactId,
        attributeKeyId: {
          in: attributeKeyIdsToDelete,
        },
      },
    });
  }

  return {
    success: true,
  };
};

/** The caller's loaded attributes as `getContactAttributes` returns them, or a fresh read without them. */
const readCurrentAttributes = async (
  contactId: string,
  storedAttributes: TStoredContactAttribute[] | undefined
): Promise<TContactAttributes> =>
  storedAttributes ? toContactAttributes(storedAttributes) : getContactAttributes(contactId);

/** `email` or `userId` as text, or null when the payload leaves it out. */
const toOptionalString = (value: string | number | boolean | undefined): string | null =>
  value === undefined ? null : String(value);

/**
 * The attributes to write once the identity rules ran: an email or userId another contact already
 * holds is dropped, and the contact keeps at least one of the two.
 */
const resolveIdentityAttributes = ({
  coercedAttributes,
  contactAttributesParam,
  emailValue,
  userIdValue,
  currentAttributes,
  emailExists,
  userIdExists,
  messages,
}: {
  coercedAttributes: Record<string, string | number>;
  contactAttributesParam: TContactAttributesInput;
  emailValue: string | null;
  userIdValue: string | null;
  currentAttributes: Awaited<ReturnType<typeof getContactAttributes>>;
  emailExists: boolean;
  userIdExists: boolean;
  messages: TAttributeUpdateMessage[];
}) => {
  let ignoreEmailAttribute = false;
  let ignoreUserIdAttribute = false;
  let contactAttributes = { ...coercedAttributes };

  // Determine what the final email and userId values will be after this update
  // Only consider a value as "submitted" if it was explicitly included in the attributes
  const emailWasSubmitted = "email" in contactAttributesParam;
  const userIdWasSubmitted = "userId" in contactAttributesParam;

  const submittedEmail = emailWasSubmitted ? (emailValue?.trim() ?? "") : null;
  const submittedUserId = userIdWasSubmitted ? (userIdValue?.trim() ?? "") : null;

  const currentEmail = currentAttributes.email || "";
  const currentUserId = currentAttributes.userId || "";

  // Calculate final values:
  // - If not submitted, keep current value
  // - If submitted but duplicate exists, keep current value
  // - If submitted and no duplicate, use submitted value
  const getFinalEmail = (): string => {
    if (submittedEmail === null) return currentEmail;
    if (emailExists) return currentEmail;
    return submittedEmail;
  };

  const getFinalUserId = (): string => {
    if (submittedUserId === null) return currentUserId;
    if (userIdExists) return currentUserId;
    return submittedUserId;
  };

  const finalEmail = getFinalEmail();
  const finalUserId = getFinalUserId();

  // Ensure at least one of email or userId will have a value after update
  if (!finalEmail && !finalUserId) {
    // If both would be empty, preserve the current values
    if (currentEmail) {
      contactAttributes.email = currentEmail;
    }
    if (currentUserId) {
      contactAttributes.userId = currentUserId;
    }
    messages.push({ code: "email_or_userid_required", params: {} });
  }

  if (emailExists) {
    const { email: _email, ...rest } = contactAttributes;
    contactAttributes = rest;
    ignoreEmailAttribute = true;
  }

  if (userIdExists) {
    const { userId: _userId, ...rest } = contactAttributes;
    contactAttributes = rest;
    ignoreUserIdAttribute = true;
  }

  return { contactAttributes, ignoreEmailAttribute, ignoreUserIdAttribute };
};

/**
 * The new attribute keys that will be created: safe, unreserved and within the limit. The rest are
 * skipped and reported in `errors` or `messages`.
 */
const selectNewAttributesToCreate = ({
  workspaceId,
  newAttributes,
  existingKeyCount,
  messages,
  errors,
}: {
  workspaceId: string;
  newAttributes: TNewAttributeWrite[];
  existingKeyCount: number;
  messages: TAttributeUpdateMessage[];
  errors: TAttributeUpdateMessage[];
}): TNewAttributeWrite[] => {
  // Validate that new attribute keys are safe identifiers
  const validNewAttributes: typeof newAttributes = [];
  const invalidKeys: string[] = [];
  const reservedKeys: string[] = [];

  for (const attr of newAttributes) {
    if (!isSafeIdentifier(attr.key)) {
      invalidKeys.push(attr.key);
    } else if (isReservedFutureDefaultAttributeKey(attr.key)) {
      reservedKeys.push(attr.key);
    } else {
      validNewAttributes.push(attr);
    }
  }

  // Add error message for invalid keys
  if (invalidKeys.length > 0) {
    errors.push({
      code: "invalid_attribute_keys",
      params: { keys: invalidKeys.join(", ") },
    });
    logger.warn({ workspaceId, invalidKeys }, "SDK tried to create attributes with invalid keys - skipping");
  }

  if (reservedKeys.length > 0) {
    errors.push({
      code: "reserved_attribute_keys",
      params: { issue: getReservedFutureDefaultAttributeKeyIssue(reservedKeys) },
    });
    logger.warn(
      { workspaceId, reservedKeys },
      "SDK tried to create reserved future default attribute keys - skipping"
    );
  }

  if (validNewAttributes.length === 0) return [];

  if (existingKeyCount + validNewAttributes.length > MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT) {
    // Add warning to details about skipped attributes
    messages.push({
      code: "attribute_limit_exceeded",
      params: {
        count: validNewAttributes.length.toString(),
        limit: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT.toString(),
      },
    });
    return [];
  }

  return validNewAttributes;
};

/**
 * Refuses a value that holds a NULL byte (ENG-4019): Postgres `text` cannot store U+0000, so it would
 * fail the write with 22021 and a 500. Called only on values that would reach Postgres, so a value
 * under a key that is skipped anyway (invalid, reserved, over the limit, wrong type, dropped) still
 * leaves the rest of the request to go through, as it did before.
 */
const assertNoNullByte = (key: string, value: unknown): void => {
  if (typeof value === "string" && hasNullByte(value)) {
    throw new ValidationError(`Attribute ${JSON.stringify(key)} ${NULL_BYTE_REASON}`);
  }
};

/** `ZUserEmail`'s length cap: the email lookup refuses a longer one with a plain `ValidationError`. */
const LOOKUP_EMAIL_MAX_LENGTH = 255;

/** An identity (`email`, `userId`) over the length cap, refused before any write (ENG-1744). Answers 400. */
export class ContactIdentityTooLongError extends ValidationError {}

/** New and changed emails must also fit the email lookup, before any contact is written. */
export const assertEmailWithinLookupLimit = (email: unknown): void => {
  if (typeof email === "string" && email.length > LOOKUP_EMAIL_MAX_LENGTH) {
    throw new ContactIdentityTooLongError(
      `email must be at most ${String(LOOKUP_EMAIL_MAX_LENGTH)} characters`
    );
  }
};

/**
 * Applies the value length cap (ENG-1744) before any write. An overlong `email` or `userId` is refused: a
 * long incompressible one overflows the attribute index and fails the write, and a shortened one would
 * merge or split contacts. An overlong custom value is truncated where it is stored. An overlong value
 * the contact already holds is dropped from `attributes` rather than written again (and truncated), so a
 * form or SDK that sends every attribute back leaves a value stored before the cap as it is.
 */
const applyValueLengthCap = (
  attributes: Record<string, string | number>,
  currentAttributes: TContactAttributes
): void => {
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value !== "string" || !isContactAttributeValueTooLong(value)) continue;
    if (value === currentAttributes[key]) {
      delete attributes[key];
      continue;
    }
    const issue = getContactIdentityAttributeLengthIssue(key, value);
    if (issue) throw new ContactIdentityTooLongError(issue);
  }
};

/** The submitted identities to look up: one too long for its lookup is left out (ENG-1744). */
const getIdentityLookupValues = (
  emailValue: string | null,
  userIdValue: string | null
): { lookupEmail: string | null; lookupUserId: string | null } => ({
  lookupEmail: emailValue && emailValue.length <= LOOKUP_EMAIL_MAX_LENGTH ? emailValue : null,
  lookupUserId: userIdValue && !isContactAttributeValueTooLong(userIdValue) ? userIdValue : null,
});

/**
 * Refuses a changed identity over the cap, or a changed email too long for its lookup, before any write
 * (ENG-1744). One the contact already holds is its own, so it skipped the lookups and is left as it is.
 */
const assertIdentitiesWithinCap = (
  coercedAttributes: Record<string, string | number>,
  currentAttributes: TContactAttributes,
  emailValue: string | null
): void => {
  applyValueLengthCap(coercedAttributes, currentAttributes);
  if (emailValue !== currentAttributes.email) assertEmailWithinLookupLimit(emailValue);
};

/**
 * Updates or creates contact attributes.
 *
 * @param contactId - The ID of the contact to update
 * @param userId - The user ID of the contact
 * @param workspaceId - The workspace the request came from; its contact directory scopes the keys
 * @param contactAttributesParam - The attributes to update/create
 * @param deleteRemovedAttributes - When true, deletes attributes that exist in DB but are not in the payload.
 * Use this for UI forms where all attributes are submitted. Default is false (merge behavior) for API calls.
 * @param storedAttributes - The contact's attribute values as the caller already loaded them (ENG-7955).
 * When given, they are not read again, and a value whose typed columns equal the stored ones is not
 * written. Pass every stored attribute of this contact, read in the same request.
 */
export const updateAttributes = async (
  contactId: string,
  userId: string,
  workspaceId: string,
  contactAttributesParam: TContactAttributesInput,
  deleteRemovedAttributes: boolean = false,
  storedAttributes?: TStoredContactAttribute[]
): Promise<{
  success: boolean;
  messages?: TAttributeUpdateMessage[];
  errors?: TAttributeUpdateMessage[];
  ignoreEmailAttribute?: boolean;
  ignoreUserIdAttribute?: boolean;
}> => {
  validateInputs(
    [contactId, ZId],
    [userId, ZString],
    [workspaceId, ZId],
    [contactAttributesParam, ZContactAttributesInput]
  );

  const messages: TAttributeUpdateMessage[] = [];
  const errors: TAttributeUpdateMessage[] = [];

  // Coerce boolean values to strings (SDK may send booleans for string attributes)
  const coercedAttributes: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(contactAttributesParam)) {
    coercedAttributes[key] = typeof value === "boolean" ? String(value) : value;
  }

  const emailValue = toOptionalString(contactAttributesParam.email);
  const userIdValue = toOptionalString(contactAttributesParam.userId);

  // Both are looked up below, and a NULL byte fails the lookup itself.
  assertNoNullByte("email", emailValue);
  assertNoNullByte("userId", userIdValue);

  // An identity too long for its lookup is not looked up: it is either the contact's own, or refused
  // below with a 400 before any write (ENG-1744).
  const { lookupEmail, lookupUserId } = getIdentityLookupValues(emailValue, userIdValue);

  // Keys and the email/userId checks belong to the workspace's contact directory. Throws for a workspace
  // with no directory, before anything is read or written.
  const { id: directoryId } = await requireWorkspaceContactDirectory(workspaceId);

  // Fetch current attributes, contact attribute keys, and email/userId checks in parallel. The contact
  // must be in the same directory the keys come from: a caller checked it through the workspace, but the
  // workspace may have changed directory since, and another directory's keys must never land on it.
  const [
    contactInDirectory,
    currentAttributes,
    contactAttributeKeys,
    existingEmailAttribute,
    existingUserIdAttribute,
  ] = await Promise.all([
    prisma.contact.findFirst({ where: { id: contactId, directoryId }, select: { id: true } }),
    readCurrentAttributes(contactId, storedAttributes),
    getContactAttributeKeysOfDirectory(directoryId),
    lookupEmail ? hasEmailAttribute(lookupEmail, directoryId, contactId) : Promise.resolve(null),
    lookupUserId ? hasUserIdAttribute(lookupUserId, directoryId, contactId) : Promise.resolve(null),
  ]);
  if (!contactInDirectory) throw new ResourceNotFoundError("contact", contactId);
  assertIdentitiesWithinCap(coercedAttributes, currentAttributes, emailValue);

  // Process email and userId existence early
  const emailExists = !!existingEmailAttribute;
  const userIdExists = !!existingUserIdAttribute;

  // Remove email and/or userId from attributes if they already exist on another contact
  const { contactAttributes, ignoreEmailAttribute, ignoreUserIdAttribute } = resolveIdentityAttributes({
    coercedAttributes,
    contactAttributesParam,
    emailValue,
    userIdValue,
    currentAttributes,
    emailExists,
    userIdExists,
    messages,
  });
  // An identity restored from the stored one (a blank one submitted) equals it: not written, so not cut.
  applyValueLengthCap(contactAttributes, currentAttributes);

  // Create lookup map for attribute keys
  const contactAttributeKeyMap = new Map(contactAttributeKeys.map((ack) => [ack.key, ack]));

  // Separate existing and new attributes, validating types for existing attributes
  const { existingAttributes, newAttributes } = splitAttributesByKey(
    contactAttributes,
    contactAttributeKeyMap,
    messages
  );

  const newAttributesToCreate = selectNewAttributesToCreate({
    workspaceId,
    newAttributes,
    existingKeyCount: contactAttributeKeys.length,
    messages,
    errors,
  });

  // Checked before any write, so a refused request changes nothing.
  for (const { key, columns } of existingAttributes) assertNoNullByte(key, columns.value);
  for (const { key, value } of newAttributesToCreate) assertNoNullByte(key, value);

  // Delete attributes that were removed (only when explicitly requested)
  // This is used by UI forms where all attributes are submitted
  // For API calls, we want merge behavior by default (only update passed attributes)
  if (deleteRemovedAttributes) {
    await deleteAttributes(contactId, currentAttributes, contactAttributesParam, contactAttributeKeys);
  }

  if (emailExists) {
    messages.push({ code: "email_already_exists", params: {} });
  }

  if (userIdExists) {
    messages.push({ code: "userid_already_exists", params: {} });
  }

  // A value the caller loaded and that the write would leave as it is takes no row lock (ENG-7955).
  const changedExistingAttributes = selectChangedWrites(existingAttributes, storedAttributes);
  const identifyWriter = createIdentifyAttributeWriter({
    contactId,
    userId,
    workspaceId,
    directoryId,
    storedAttributes,
  });
  if (changedExistingAttributes.length > 0) {
    await upsertExistingAttributes(contactId, workspaceId, changedExistingAttributes, identifyWriter);
  }

  // Then create the new attributes, if any survived the checks
  if (newAttributesToCreate.length > 0) {
    await createAttributeKeysAndValues({
      contactId,
      workspaceId,
      directoryId,
      newAttributes: newAttributesToCreate,
      messages,
      identifyWriter,
    });
  }

  return {
    success: true,
    messages: messages.length > 0 ? messages : undefined,
    errors: errors.length > 0 ? errors : undefined,
    ignoreEmailAttribute,
    ignoreUserIdAttribute,
  };
};
