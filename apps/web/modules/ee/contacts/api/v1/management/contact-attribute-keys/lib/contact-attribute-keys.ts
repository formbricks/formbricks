import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { DatabaseError, InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import { formatSnakeCaseToTitleCase } from "@formbricks/types/safe-identifier";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { TContactAttributeKeyCreateInput } from "@/modules/ee/contacts/api/v1/management/contact-attribute-keys/[contactAttributeKeyId]/types/contact-attribute-keys";
import {
  getReservedFutureDefaultAttributeKeyIssue,
  isReservedFutureDefaultAttributeKey,
} from "@/modules/ee/contacts/lib/attribute-key-policy";
import { whereAttributeKeysOfDirectory } from "@/modules/ee/contacts/lib/attribute-key-scope";
import {
  selectContactAttributeKey,
  withCallerWorkspace,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  getReportingWorkspaceByDirectory,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";

/**
 * Every key of the contact directories the given workspaces use. Two of those workspaces on one
 * directory see the same keys, so each key is listed once, under one of them.
 */
export const getContactAttributeKeys = reactCache(
  async (workspaceIds: string[], limit: number, offset: number): Promise<TContactAttributeKey[]> => {
    try {
      const workspaceByDirectory = await getReportingWorkspaceByDirectory(workspaceIds);
      if (workspaceByDirectory.size === 0) return [];

      const contactAttributeKeys = await prisma.contactAttributeKey.findMany({
        where: { directoryId: { in: [...workspaceByDirectory.keys()] } },
        select: { ...selectContactAttributeKey, directoryId: true },
        orderBy: { id: "asc" },
        take: limit,
        skip: offset,
      });

      return contactAttributeKeys.flatMap(({ directoryId, ...key }) => {
        const workspaceId = directoryId ? workspaceByDirectory.get(directoryId) : undefined;
        return workspaceId ? [withCallerWorkspace(key, workspaceId)] : [];
      });
    } catch (error) {
      if (isPrismaKnownRequestError(error)) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

export const createContactAttributeKey = async (
  workspaceId: string,
  data: TContactAttributeKeyCreateInput
): Promise<TContactAttributeKey | null> => {
  if (isReservedFutureDefaultAttributeKey(data.key)) {
    throw new InvalidInputError(getReservedFutureDefaultAttributeKeyIssue([data.key]));
  }

  try {
    // The count and the insert run under the workspace's lock (`withWorkspaceDirectory`), so a key can't
    // land in a directory the workspace has just left. Keys, and their cap, are per directory.
    const contactAttributeKey = await withWorkspaceDirectory(workspaceId, async (tx, directory) => {
      const contactAttributeKeysCount = await tx.contactAttributeKey.count({
        where: whereAttributeKeysOfDirectory(directory.id),
      });
      if (contactAttributeKeysCount >= MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT) {
        throw new OperationNotAllowedError(
          `Maximum number of attribute keys (${MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT}) reached for the contact directory of workspace ${workspaceId}`
        );
      }
      return tx.contactAttributeKey.create({
        data: {
          key: data.key,
          name: data.name ?? formatSnakeCaseToTitleCase(data.key),
          type: data.type,
          description: data.description ?? "",
          ...(data.dataType && { dataType: data.dataType }),
          directoryId: directory.id,
          workspaceId,
        },
        select: selectContactAttributeKey,
      });
    });

    return withCallerWorkspace(contactAttributeKey, workspaceId);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      // A caller mistake, not a server fault: the route shows this message at 400.
      throw new InvalidInputError("Attribute key already exists");
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};
