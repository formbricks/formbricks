import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { normalizeLanguageCode } from "@formbricks/i18n-utils";
import {
  TContactAttributesInput,
  getContactIdentityAttributeLengthIssue,
} from "@formbricks/types/contact-attribute";
import { TJsPersonState } from "@formbricks/types/js";
import { cache } from "@/lib/cache";
import { uniqueAttributeKey, whereDirectoryAttributeKey } from "@/lib/contacts/attribute-key-scope";
import { toLegacyLanguageCodes } from "@/lib/i18n/utils";
import { formatAttributeMessage } from "@/modules/ee/contacts/lib/attribute-messages";
import {
  ContactIdentityTooLongError,
  assertEmailWithinLookupLimit,
  updateAttributes,
} from "@/modules/ee/contacts/lib/attributes";
import { requireWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { TStoredContactAttribute } from "@/modules/ee/contacts/lib/stored-attributes";
import { getPersonSegmentIds } from "./segments";

/** Message codes whose presence alone reveals whether an identifier is already a contact here. */
const EXISTENCE_REVEALING_MESSAGE_CODES = new Set(["email_already_exists", "userid_already_exists"]);

/**
 * Shared select for the two contact-state branches (existing contact vs newly created). Kept in one
 * place so both produce the identical shape that feeds buildUserStateFromContact and the in-memory
 * survey-interaction evaluator. `createdAt`/`finished` on responses (and `createdAt` on displays) are
 * consumed by that evaluator (see getPersonSegmentIds), which relies on the load being complete — do
 * NOT add a `take` limit without also bounding it by the widest interaction window, or the in-memory
 * and Prisma evaluators would diverge.
 */
const contactStateSelect = {
  id: true,
  attributes: {
    select: {
      id: true,
      updatedAt: true,
      attributeKeyId: true,
      attributeKey: { select: { key: true, dataType: true } },
      value: true,
      valueNumber: true,
      valueDate: true,
    },
  },
  responses: {
    select: { surveyId: true, createdAt: true, finished: true, survey: { select: { workspaceId: true } } },
  },
  displays: {
    select: { surveyId: true, createdAt: true, survey: { select: { workspaceId: true } } },
    orderBy: { createdAt: "desc" as const },
  },
} satisfies Prisma.ContactSelect;

/**
 * The contact with this userId in the directory, with everything the user state needs, in one query.
 * By directory only: in a shared directory the contact may have been created from another workspace.
 */
const getContactWithFullData = async (directoryId: string, userId: string) => {
  return prisma.contact.findFirst({
    where: {
      directoryId,
      attributes: {
        some: {
          attributeKey: whereDirectoryAttributeKey(directoryId, "userId"),
          value: userId,
        },
      },
    },
    select: contactStateSelect,
  });
};

/** Throws `ContactIdentityTooLongError` when the new contact's `userId` or `email` is over the cap. */
const assertNewIdentityWithinCap = (userId: string, attributes: TContactAttributesInput | undefined) => {
  const issue = getContactIdentityAttributeLengthIssue("userId", userId);
  if (issue) throw new ContactIdentityTooLongError(issue);
  assertEmailWithinLookupLimit(attributes?.email);
};

/** Creates the contact in the directory, recording the workspace it was created from. */
const createContact = async (directoryId: string, workspaceId: string, userId: string) => {
  return prisma.contact.create({
    data: {
      directory: {
        connect: { id: directoryId },
      },
      workspace: {
        connect: { id: workspaceId },
      },
      attributes: {
        create: [
          {
            attributeKey: {
              connect: uniqueAttributeKey(directoryId, "userId"),
            },
            value: userId,
          },
        ],
      },
    },
    select: contactStateSelect,
  });
};

/**
 * Build user state from already-fetched contact data
 * Eliminates the need for separate getUserState query
 */
const buildUserStateFromContact = async (
  contactData: NonNullable<Awaited<ReturnType<typeof getContactWithFullData>>>,
  workspaceId: string,
  directoryId: string,
  userId: string,
  device: "phone" | "desktop"
) => {
  // A failed segment check fails the request (ENG-3725): an empty list would tell the SDK the contact is
  // in no segments and hide every segment-targeted survey until the next sync.
  // The contact's displays/responses are already loaded here, so interaction-only segments can be
  // evaluated in memory without any additional query (see getPersonSegmentIds).
  const segments = await getPersonSegmentIds(workspaceId, directoryId, contactData.id, userId, device, {
    displays: contactData.displays,
    responses: contactData.responses,
  });

  // In a shared directory the contact also has displays and responses from other workspaces' surveys.
  // Segments above use them all (a shared segment can filter on any of them), but the SDK only gets this
  // workspace's: they drive its recontact wait and must not reveal the other workspaces' survey ids.
  const ownDisplays = contactData.displays.filter((display) => display.survey.workspaceId === workspaceId);
  const displays = ownDisplays.map((display) => ({
    surveyId: display.surveyId,
    createdAt: display.createdAt,
  }));

  const responses = contactData.responses
    .filter((response) => response.survey.workspaceId === workspaceId)
    .map((response) => response.surveyId);

  const lastDisplayAt = ownDisplays.length > 0 ? ownDisplays[0].createdAt : null;

  return {
    contactId: contactData.id,
    userId,
    segments,
    displays,
    responses,
    lastDisplayAt,
  };
};

/**
 * A contact `language` value that doesn't canonicalize (normalizeLanguageCode -> null) may still be a
 * legitimate, user-configured survey-language ALIAS (the documented `setLanguage("<alias>")`), not junk.
 * Match it (case-insensitively) against the workspace's configured languages and return the CONFIGURED
 * form — the alias exactly as stored (or the code) — so the persisted value stays consistent with the
 * workspace config regardless of the caller's casing, mirroring how codes are canonicalized. Returns null for genuine junk.
 * Only called on the rare non-canonical branch, so the common language-code path pays no extra query.
 */
const resolveWorkspaceLanguageIdentifier = async (
  workspaceId: string,
  value: string
): Promise<string | null> => {
  const target = value.toLowerCase();
  // Cache the workspace's language list (rarely-changing config) so repeated non-canonical writes don't
  // each hit the DB. TTL matches the environment-state cache (createCacheKey.workspace.state) which serves
  // these same languages to SDKs, so this adds no staleness beyond what already exists for this data — a
  // newly-added alias is likewise picked up within the TTL.
  const languages = await cache.withCache(
    () =>
      prisma.language.findMany({
        where: { workspaceId },
        select: { code: true, alias: true },
      }),
    createCacheKey.workspace.languages(workspaceId),
    60 * 1000 // 1 minute in milliseconds
  );
  const match = languages.find((l) => l.code.toLowerCase() === target || l.alias?.toLowerCase() === target);
  if (!match) return null;
  // Return the configured casing: the alias if the value matched the alias, otherwise the code.
  return match.alias?.toLowerCase() === target ? match.alias : match.code;
};

/**
 * The attributes with `language` in its canonical BCP-47 tag (or a configured alias); an invalid one is
 * dropped, and returned so the caller can say so.
 */
const normalizeLanguageAttribute = async (
  workspaceId: string,
  attributes: TContactAttributesInput | undefined
): Promise<{
  normalizedAttributes: TContactAttributesInput | undefined;
  droppedInvalidLanguage: string | null;
}> => {
  if (!attributes || !("language" in attributes)) {
    return { normalizedAttributes: attributes, droppedInvalidLanguage: null };
  }
  let normalizedAttributes: TContactAttributesInput;
  let droppedInvalidLanguage: string | null = null;
  const { language: rawLanguage, ...otherAttributes } = attributes;
  // `rawLanguage` is string | number | boolean — stringify once, then decide on the *trimmed* content,
  // so falsy-but-real values (0, false, "0") are treated like any other invalid code while blank or
  // whitespace-only input stays silent (truthiness alone would drop 0/false without a message).
  const languageStr = String(rawLanguage);
  const trimmedLanguage = languageStr.trim();
  const canonicalLanguage = trimmedLanguage ? normalizeLanguageCode(languageStr) : null;
  const configuredLanguage =
    !canonicalLanguage && trimmedLanguage
      ? await resolveWorkspaceLanguageIdentifier(workspaceId, trimmedLanguage)
      : null;
  if (canonicalLanguage) {
    normalizedAttributes = { ...otherAttributes, language: canonicalLanguage };
  } else if (configuredLanguage) {
    // Not a canonicalizable code, but it matches a configured survey-language alias in this workspace
    // (documented setLanguage("<alias>")). Store the configured form (not the caller's casing) so the
    // persisted/echoed value is consistent with the workspace config, and alias matching keeps working.
    normalizedAttributes = { ...otherAttributes, language: configuredLanguage };
  } else {
    normalizedAttributes = otherAttributes;
    // Surface a non-blank, unrecognized value back to the caller; blank/whitespace-only stays silent.
    if (trimmedLanguage) droppedInvalidLanguage = languageStr;
  }
  return { normalizedAttributes, droppedInvalidLanguage };
};

/** The language echoed to the SDK: a canonical code in its first legacy form, anything else verbatim. */
const toResponseLanguage = (language: string | undefined): string | undefined => {
  const storedCanonicalLanguage = language ? normalizeLanguageCode(language) : null;
  return storedCanonicalLanguage
    ? (toLegacyLanguageCodes(storedCanonicalLanguage)[0] ?? storedCanonicalLanguage)
    : (language ?? undefined);
};

/** The contact's loaded attributes, handed to `updateAttributes` so it neither re-reads nor rewrites them. */
const toStoredAttributes = (
  attributes: NonNullable<Awaited<ReturnType<typeof getContactWithFullData>>>["attributes"]
): TStoredContactAttribute[] =>
  attributes.map(({ id, updatedAt, attributeKeyId, attributeKey, value, valueNumber, valueDate }) => ({
    id,
    updatedAt,
    attributeKeyId,
    key: attributeKey.key,
    dataType: attributeKey.dataType,
    value,
    valueNumber,
    valueDate,
  }));

export const updateUser = async (
  workspaceId: string,
  userId: string,
  device: "phone" | "desktop",
  attributes?: TContactAttributesInput
): Promise<{ state: TJsPersonState; messages?: string[]; errors?: string[] }> => {
  // Throws for a workspace with no directory, before anything is read or written.
  const { id: directoryId } = await requireWorkspaceContactDirectory(workspaceId);

  // Single comprehensive query - gets contact + user state data
  let contactData = await getContactWithFullData(directoryId, userId);

  // Create contact if doesn't exist
  if (!contactData) {
    // A new identity over the cap is refused before the contact is created (ENG-1744): a long
    // incompressible one overflows the attribute index, and a shortened one would merge or split
    // contacts. An existing contact's own identity, stored before the cap, is found above and kept; a
    // changed one is refused by `updateAttributes`.
    assertNewIdentityWithinCap(userId, attributes);
    contactData = await createContact(directoryId, workspaceId, userId);
  }

  // Process contact attributes efficiently (single pass)
  const contactAttributes = contactData.attributes.reduce(
    (acc, ctx) => {
      acc[ctx.attributeKey.key] = ctx.value;
      return acc;
    },
    {} as Record<string, string>
  );

  let messages: string[] = [];
  let errors: string[] = [];
  let language = contactAttributes.language;

  // Standardize the contact's `language` attribute to its canonical BCP-47 tag on write (ENG-1067), so a
  // legacy SDK `setLanguage("de")` lands as `de-DE`. An invalid or blank language is dropped from the
  // payload — the rest of the attributes still persist — rather than stored verbatim. (The SDK never
  // validated `setLanguage`, so callers could send anything; this keeps junk out of the column going
  // forward. Pre-existing invalid values are left as-is; they simply don't match any survey language.)
  const { normalizedAttributes, droppedInvalidLanguage } = await normalizeLanguageAttribute(
    workspaceId,
    attributes
  );

  // Handle attribute updates efficiently
  if (normalizedAttributes && Object.keys(normalizedAttributes).length > 0) {
    // Fast path: skip updateAttributes and its reads when every value matches the stored text. It
    // compares raw values, so a number or date always passes here; updateAttributes then compares the
    // typed columns and writes only what really changed (ENG-7955).
    const hasChanges = Object.entries(normalizedAttributes).some(
      ([key, value]) => value !== contactAttributes[key]
    );

    if (hasChanges) {
      const {
        success,
        messages: updateAttrMessages,
        errors: updateAttrErrors,
      } = await updateAttributes(
        contactData.id,
        userId,
        workspaceId,
        normalizedAttributes,
        false,
        toStoredAttributes(contactData.attributes)
      );

      // This runs on the *unauthenticated* public client endpoint, and workspaceId is public — it ships
      // in the widget snippet on the customer's own site. Echoing "the email/userId already exists"
      // turns the endpoint into an oracle for "is this address a contact of this organization?",
      // answerable for any address an attacker cares to try. The SDK only debug-logs these two, so
      // withholding them costs nothing; genuine `errors` are still returned in full.
      messages =
        updateAttrMessages
          ?.filter((message) => !EXISTENCE_REVEALING_MESSAGE_CODES.has(message.code))
          .map(formatAttributeMessage) ?? [];
      errors = updateAttrErrors?.map(formatAttributeMessage) ?? [];

      // Update language if provided (used in response state)
      if (success && normalizedAttributes.language) {
        language = String(normalizedAttributes.language);
      }
    }
  }

  // Tell the caller we ignored an invalid language (mirrors how skipped/invalid attributes are surfaced).
  if (droppedInvalidLanguage) {
    messages.push(
      formatAttributeMessage({
        code: "invalid_language_ignored",
        params: { language: droppedInvalidLanguage },
      })
    );
  }

  // Build user state from already-fetched data (no additional query needed)
  const userStateData = await buildUserStateFromContact(
    contactData,
    workspaceId,
    directoryId,
    userId,
    device
  );

  // Transitional SDK back-compat (ENG-1067): echo the language to the SDK in a legacy form (the first
  // known alias), matching the legacy codes the client environment serializer exposes, so SDK clients
  // that match the display language by exact code keep working until the canonical-aware versions are
  // adopted (notably older React Native apps). A canonicalizable code is echoed in its legacy form; a
  // non-canonicalizable stored value is a verified survey-language alias (the write path only stores those
  // or canonical codes), so echo it verbatim so the SDK still matches the aliased language. Remove once
  // those clients have drained.
  const responseLanguage = toResponseLanguage(language);

  return {
    state: {
      data: {
        ...userStateData,
        language: responseLanguage,
      },
      expiresAt: new Date(Date.now() + 1000 * 60 * 30), // 30 minutes
    },
    messages: messages.length > 0 ? messages : undefined,
    errors: errors.length > 0 ? errors : undefined,
  };
};
