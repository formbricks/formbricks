import { prisma } from "@formbricks/database";
import { whereAttributeKey } from "@/modules/ee/contacts/lib/attribute-key-scope";

/**
 * Contact ids by either key a directory keeps unique, `email` or `userId`: a map of value ->
 * `contact.id` for the values that matched a contact of the workspace's directory, in one deduped query.
 * The map is keyed by caller text, so read it with `Object.hasOwn`.
 */
export const getContactIdsByAttributeValues = async (
  workspaceId: string,
  key: "email" | "userId",
  values: string[]
): Promise<Record<string, string>> => {
  const uniqueValues = [...new Set(values.filter((value): value is string => Boolean(value)))];
  if (uniqueValues.length === 0) return {};

  const attributes = await prisma.contactAttribute.findMany({
    where: {
      attributeKey: whereAttributeKey(workspaceId, key),
      value: { in: uniqueValues },
    },
    select: { value: true, contactId: true },
  });

  return Object.fromEntries(
    attributes.map((attribute: { value: string; contactId: string }) => [
      attribute.value,
      attribute.contactId,
    ])
  );
};

/**
 * Resolves external user identifiers (a feedback record's `user_id`) to Formbricks contact ids
 * within a workspace. Runs a single deduped query — the `userId` contact attribute is unique per
 * workspace — so callers can resolve a whole page of records at once instead of per record.
 *
 * @returns a map of `user_id` -> `contact.id` for the ids that matched an existing contact.
 */
export const getContactIdsByUserIds = (
  workspaceId: string,
  userIds: string[]
): Promise<Record<string, string>> => getContactIdsByAttributeValues(workspaceId, "userId", userIds);
