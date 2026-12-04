import "server-only";
import { prisma } from "@formbricks/database";
import { whereAttributeKey } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { whereContactsOfWorkspace } from "@/modules/ee/contacts/lib/contact-directory";

/** How a create row names its contact: exactly one of its ID, email or user ID (spec 5.2, "Contact"). */
export type TSurveyInviteContactRef = { id: string } | { email: string } | { userId: string };

export type TSurveyInviteContactLookup = (ref: TSurveyInviteContactRef) => string | null;

const attributeMatches = async (workspaceId: string, key: "email" | "userId", values: string[]) => {
  if (values.length === 0) return new Map<string, string>();
  const rows = await prisma.contactAttribute.findMany({
    where: { attributeKey: whereAttributeKey(workspaceId, key), value: { in: values } },
    select: { contactId: true, value: true },
  });
  // Both keys are unique in a directory, so a value names one contact.
  return new Map(rows.map((row) => [row.value, row.contactId]));
};

/**
 * Resolve every contact a create call names, in three queries at most, inside the workspace's contact
 * directory: an ID only counts when the contact is in it, and email and user ID are looked up through its
 * attribute keys. A workspace without a directory finds nobody.
 */
export const resolveSurveyInviteContacts = async (
  workspaceId: string,
  refs: readonly TSurveyInviteContactRef[]
): Promise<TSurveyInviteContactLookup> => {
  const ids = [...new Set(refs.flatMap((ref) => ("id" in ref ? [ref.id] : [])))];
  const emails = [...new Set(refs.flatMap((ref) => ("email" in ref ? [ref.email] : [])))];
  const userIds = [...new Set(refs.flatMap((ref) => ("userId" in ref ? [ref.userId] : [])))];

  const [byId, byEmail, byUserId] = await Promise.all([
    ids.length === 0
      ? Promise.resolve(new Set<string>())
      : prisma.contact
          .findMany({
            where: { id: { in: ids }, ...whereContactsOfWorkspace(workspaceId) },
            select: { id: true },
          })
          .then((rows) => new Set(rows.map((row) => row.id))),
    attributeMatches(workspaceId, "email", emails),
    attributeMatches(workspaceId, "userId", userIds),
  ]);

  return (ref) => {
    if ("id" in ref) return byId.has(ref.id) ? ref.id : null;
    if ("email" in ref) return byEmail.get(ref.email) ?? null;
    return byUserId.get(ref.userId) ?? null;
  };
};
