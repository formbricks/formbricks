import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { whereAttributeKey, whereDirectoryAttributeKey } from "@/lib/contacts/attribute-key-scope";
import type { TResolvedClientWorkspace } from "@/lib/utils/resolve-client-id";
import { lockWorkspaceDirectory } from "@/modules/ee/contacts/lib/contact-directory";

/** A write holds the membership lock until commit. A duplicate only needs it for the check itself. */
export const hasCurrentContactDirectory = async (
  workspace: TResolvedClientWorkspace,
  tx: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  if (!workspace.contactDirectoryId) return false;
  return (await lockWorkspaceDirectory(tx, workspace.id, workspace.contactDirectoryId)) !== null;
};

export const getContactByUserId = reactCache(
  async (
    workspace: string | TResolvedClientWorkspace,
    userId: string
  ): Promise<{
    id: string;
    attributes: TContactAttributes;
  } | null> => {
    let attributeKey;
    if (typeof workspace === "string") {
      attributeKey = whereAttributeKey(workspace, "userId");
    } else {
      if (!workspace.contactDirectoryId) return null;
      attributeKey = whereDirectoryAttributeKey(workspace.contactDirectoryId, "userId");
    }
    const contact = await prisma.contact.findFirst({
      where: {
        attributes: {
          some: {
            attributeKey,
            value: userId,
          },
        },
      },
      select: {
        id: true,
        attributes: {
          select: {
            attributeKey: { select: { key: true } },
            value: true,
          },
        },
      },
    });

    if (!contact) {
      return null;
    }

    const contactAttributes = contact.attributes.reduce<TContactAttributes>((acc, attr) => {
      acc[attr.attributeKey.key] = attr.value;
      return acc;
    }, {});

    return {
      id: contact.id,
      attributes: contactAttributes,
    };
  }
);
