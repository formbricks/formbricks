import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { formatSnakeCaseToTitleCase } from "@formbricks/types/safe-identifier";
import { whereAttributeKeysOfDirectory } from "@/lib/contacts/attribute-key-scope";
import { retryOnDeadlock } from "@/lib/utils/prisma-deadlock";
import { TAttributeUpdateMessage } from "./attribute-messages";
import { prepareNewSDKAttributeForStorage } from "./attribute-storage";
import { TDirectoryAttributeKey } from "./contact-attribute-keys";
import { compareCodeUnits } from "./directory-contact-bulk-plan";
import { type TIdentifyAttributeWriter } from "./identify-attribute-writes";
import { formatValidationError, validateAndParseAttributeValue } from "./validate-attribute-type";

type TExistingAttributeWrite = {
  key: string;
  attributeKeyId: string;
  columns: { value: string; valueNumber: number | null; valueDate: Date | null };
};
export type TNewAttributeWrite = { key: string; value: string | number };

/** The attributes whose key exists (type-checked), and the ones that will create a key. */
export const splitAttributesByKey = (
  contactAttributes: Record<string, string | number>,
  contactAttributeKeyMap: Map<string, TDirectoryAttributeKey>,
  messages: TAttributeUpdateMessage[]
): { existingAttributes: TExistingAttributeWrite[]; newAttributes: TNewAttributeWrite[] } => {
  const existingAttributes: TExistingAttributeWrite[] = [];
  const newAttributes: { key: string; value: string | number }[] = [];

  for (const [key, value] of Object.entries(contactAttributes)) {
    const attributeKey = contactAttributeKeyMap.get(key);

    if (attributeKey) {
      // Existing attribute - validate type and prepare columns
      const validationResult = validateAndParseAttributeValue(value, attributeKey.dataType, key);

      if (validationResult.valid) {
        existingAttributes.push({
          key,
          attributeKeyId: attributeKey.id,
          columns: validationResult.parsedValue,
        });
      } else {
        // Type mismatch - add structured error
        messages.push({
          code: "attribute_type_validation_error",
          params: {
            key,
            dataType: attributeKey.dataType,
            error: formatValidationError(validationResult.error),
          },
        });
      }
    } else {
      // New attribute - will detect type on creation
      newAttributes.push({ key, value });
    }
  }

  return { existingAttributes, newAttributes };
};

/**
 * Write existing attributes with deterministic lock ordering (ENG-2252). Identify batches the values.
 */
export const upsertExistingAttributes = async (
  contactId: string,
  workspaceId: string,
  existingAttributes: TExistingAttributeWrite[],
  identifyWriter: TIdentifyAttributeWriter | undefined
): Promise<void> => {
  const orderedExistingAttributes = [...existingAttributes].sort((a, b) =>
    compareCodeUnits(a.attributeKeyId, b.attributeKeyId)
  );
  if (identifyWriter) {
    return identifyWriter.run("updateAttributes.existingAttributes", (tx, retrying) =>
      identifyWriter.upsert(tx, orderedExistingAttributes, retrying)
    );
  }
  await retryOnDeadlock(
    () =>
      prisma.$transaction(
        orderedExistingAttributes.map((attribute) => upsertAttributeValue(prisma, contactId, attribute))
      ),
    { operation: "updateAttributes.existingAttributes", contactId, workspaceId }
  );
};

/** Writes one typed value onto an attribute key, on the given client. */
const upsertAttributeValue = (
  client: Pick<Prisma.TransactionClient, "contactAttribute">,
  contactId: string,
  { attributeKeyId, columns }: TExistingAttributeWrite
) => {
  const values = { value: columns.value, valueNumber: columns.valueNumber, valueDate: columns.valueDate };
  return client.contactAttribute.upsert({
    where: { contactId_attributeKeyId: { contactId, attributeKeyId } },
    update: values,
    create: { contactId, attributeKeyId, ...values },
  });
};

/** A raced key vanished before the re-read; retried once. */
class RacedKeyVanishedError extends Error {
  constructor() {
    super("A raced attribute key vanished before the re-read");
  }
}

const NEW_KEYS_MAX_ATTEMPTS = 2;

/**
 * Creates the new keys on the directory with this contact's values, converging when a concurrent
 * identify call creates one first (ENG-4018): `skipDuplicates` turns the lost `(directoryId, key)` race
 * into a skipped row instead of a 500 (as in `contacts.ts`, `formbricks-file/resolve.ts`), and skipped
 * keys are re-read from the directory and type-checked like existing keys. In a shared directory the
 * winner may be another workspace. Keys and values commit together, in a deterministic order
 * (ENG-2252), with a bounded deadlock retry. A new key records the sending workspace as its origin.
 */
export const createAttributeKeysAndValues = async ({
  contactId,
  workspaceId,
  directoryId,
  newAttributes,
  messages,
  identifyWriter,
}: {
  contactId: string;
  workspaceId: string;
  directoryId: string;
  newAttributes: TNewAttributeWrite[];
  messages: TAttributeUpdateMessage[];
  identifyWriter: TIdentifyAttributeWriter | undefined;
}): Promise<void> => {
  // Prepare new attributes with SDK-specific type detection
  const orderedNewAttributes = newAttributes
    .map(({ key, value }) => ({ key, value, ...prepareNewSDKAttributeForStorage(value) }))
    .sort((a, b) => compareCodeUnits(a.key, b.key));

  const writeKeysAndValues = async (tx: Prisma.TransactionClient, retrying = false) => {
    const createdKeys = await tx.contactAttributeKey.createManyAndReturn({
      data: orderedNewAttributes.map(({ key, dataType }) => ({
        key,
        name: formatSnakeCaseToTitleCase(key),
        type: "custom" as const,
        dataType,
        directoryId,
        workspaceId,
      })),
      select: { id: true, key: true },
      skipDuplicates: true,
    });
    const createdKeyIds = new Map(createdKeys.map(({ key, id }) => [key, id]));

    const attributesToWrite: TExistingAttributeWrite[] = [];
    const racedAttributes: TNewAttributeWrite[] = [];
    for (const { key, value, columns } of orderedNewAttributes) {
      const attributeKeyId = createdKeyIds.get(key);
      if (attributeKeyId) attributesToWrite.push({ key, attributeKeyId, columns });
      else racedAttributes.push({ key, value });
    }

    const typeMessages: TAttributeUpdateMessage[] = [];
    if (racedAttributes.length > 0) {
      const racedKeys = await tx.contactAttributeKey.findMany({
        where: {
          ...whereAttributeKeysOfDirectory(directoryId),
          key: { in: racedAttributes.map(({ key }) => key) },
        },
      });
      const { existingAttributes, newAttributes: vanishedAttributes } = splitAttributesByKey(
        Object.fromEntries(racedAttributes.map(({ key, value }) => [key, value])),
        new Map(racedKeys.map((attributeKey) => [attributeKey.key, attributeKey])),
        typeMessages
      );
      if (vanishedAttributes.length > 0) throw new RacedKeyVanishedError();
      attributesToWrite.push(...existingAttributes);
    }

    attributesToWrite.sort((a, b) => compareCodeUnits(a.attributeKeyId, b.attributeKeyId));
    if (identifyWriter) {
      await identifyWriter.upsert(tx, attributesToWrite, retrying);
    } else {
      for (const attribute of attributesToWrite) {
        await upsertAttributeValue(tx, contactId, attribute);
      }
    }
    return { createdKeyIds, racedCount: racedAttributes.length, typeMessages };
  };

  const operation = "updateAttributes.newAttributeKeys";
  const writeWithoutIdentifySnapshot = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await retryOnDeadlock(() => prisma.$transaction(writeKeysAndValues), {
          operation,
          contactId,
          workspaceId,
        });
      } catch (error) {
        if (!(error instanceof RacedKeyVanishedError) || attempt >= NEW_KEYS_MAX_ATTEMPTS) throw error;
      }
    }
  };

  const { createdKeyIds, racedCount, typeMessages } = identifyWriter
    ? await identifyWriter.run(
        operation,
        writeKeysAndValues,
        (error) => error instanceof RacedKeyVanishedError
      )
    : await writeWithoutIdentifySnapshot();
  for (const { key, dataType } of orderedNewAttributes.filter((attribute) =>
    createdKeyIds.has(attribute.key)
  )) {
    logger.info({ workspaceId, attributeKey: key, dataType }, "Created new contact attribute");
    messages.push({ code: "new_attribute_created", params: { key, dataType } });
  }
  if (racedCount > 0) {
    logger.warn({ contactId, workspaceId, racedCount }, "Wrote onto raced contact attribute keys");
  }
  messages.push(...typeMessages);
};
