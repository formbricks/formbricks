import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ZId, ZString } from "@formbricks/types/common";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { DatabaseError } from "@formbricks/types/errors";
import { ZUserEmail } from "@formbricks/types/user";
import { validateInputs } from "@/lib/utils/validate";
import { whereDirectoryAttributeKey } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { whereContactsOfWorkspace } from "@/modules/ee/contacts/lib/contact-directory";
import { readAttributeValue } from "./attribute-storage";

const selectContactAttribute = {
  value: true,
  valueNumber: true,
  valueDate: true,
  attributeKey: {
    select: {
      key: true,
      name: true,
      type: true,
      dataType: true,
    },
  },
} satisfies Prisma.ContactAttributeSelect;

export const getContactAttributes = reactCache(async (contactId: string) => {
  validateInputs([contactId, ZId]);

  try {
    const prismaAttributes = await prisma.contactAttribute.findMany({
      where: {
        contactId,
      },
      select: selectContactAttribute,
    });

    return prismaAttributes.reduce<TContactAttributes>((acc, attr) => {
      acc[attr.attributeKey.key] = readAttributeValue(attr, attr.attributeKey.dataType);
      return acc;
    }, {});
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});

/**
 * Scoped by workspace on purpose: this feeds the contact detail page, which is reached through a
 * workspace id in the URL. `ContactAttribute` has no workspace column of its own, so the tenant
 * check goes through the contact it hangs off, which must be in the workspace's contact directory.
 */
export const getContactAttributesWithKeyInfo = reactCache(async (contactId: string, workspaceId: string) => {
  validateInputs([contactId, ZId], [workspaceId, ZId]);

  try {
    const prismaAttributes = await prisma.contactAttribute.findMany({
      where: {
        contactId,
        contact: whereContactsOfWorkspace(workspaceId),
      },
      select: selectContactAttribute,
    });

    return prismaAttributes.map((attr) => ({
      key: attr.attributeKey.key,
      name: attr.attributeKey.name,
      type: attr.attributeKey.type,
      value: readAttributeValue(attr, attr.attributeKey.dataType),
      dataType: attr.attributeKey.dataType,
    }));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});

export const hasEmailAttribute = reactCache(
  async (email: string, directoryId: string, contactId: string): Promise<boolean> => {
    validateInputs([email, ZUserEmail], [directoryId, ZId], [contactId, ZId]);

    const contactAttribute = await prisma.contactAttribute.findFirst({
      where: {
        AND: [
          {
            attributeKey: whereDirectoryAttributeKey(directoryId, "email"),
            value: email,
          },
          {
            NOT: {
              contactId,
            },
          },
        ],
      },
      select: { id: true },
    });

    return !!contactAttribute;
  }
);

export const hasUserIdAttribute = reactCache(
  async (userId: string, directoryId: string, contactId: string): Promise<boolean> => {
    validateInputs([userId, ZString], [directoryId, ZId], [contactId, ZId]);

    const contactAttribute = await prisma.contactAttribute.findFirst({
      where: {
        AND: [
          {
            attributeKey: whereDirectoryAttributeKey(directoryId, "userId"),
            value: userId,
          },
          {
            NOT: {
              contactId,
            },
          },
        ],
      },
      select: { id: true },
    });

    return !!contactAttribute;
  }
);

/** The values contacts hold for a key of `directoryId`; none for a key of another directory. */
/**
 * The distinct non-empty values of one attribute key, in value order, for the segment editor's value
 * autocomplete. One `SELECT DISTINCT … ORDER BY value LIMIT n` in Postgres (ENG-7983): Prisma's
 * `distinct` without the `nativeDistinct` preview feature reads every value of the key and de-duplicates
 * in memory. The `(attributeKeyId, value)` index lets Postgres stop after `limit` distinct values.
 */
export const getDistinctAttributeValues = reactCache(
  async (attributeKeyId: string, directoryId: string, limit: number = 100): Promise<string[]> => {
    validateInputs([attributeKeyId, ZId], [directoryId, ZId]);

    try {
      const rows = await prisma.$queryRaw<{ value: string }[]>`
        SELECT DISTINCT ca."value"
        FROM "ContactAttribute" ca
        WHERE ca."attributeKeyId" = ${attributeKeyId}
          AND ca."value" <> ''
          AND EXISTS (
            SELECT 1 FROM "ContactAttributeKey" cak
            WHERE cak."id" = ${attributeKeyId} AND cak."directoryId" = ${directoryId}
          )
        ORDER BY ca."value"
        LIMIT ${limit}
      `;

      return rows.map((r) => r.value);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);
