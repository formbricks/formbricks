import "server-only";
import { prisma } from "@formbricks/database";
import { whereContactsOfWorkspace } from "@/modules/ee/contacts/lib/contact-directory";
import { getContactIdsByAttributeValues } from "@/modules/ee/unify-feedback/lib/contacts";

/** How a create row names its contact: exactly one of its ID, email or user ID (spec 5.2, "Contact"). */
export type TSurveyInviteContactRef = { id: string } | { email: string } | { userId: string };

export type TSurveyInviteContactLookup = (ref: TSurveyInviteContactRef) => string | null;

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
    // Both keys are unique in a directory, so a value names one contact.
    getContactIdsByAttributeValues(workspaceId, "email", emails),
    getContactIdsByAttributeValues(workspaceId, "userId", userIds),
  ]);

  return (ref) => {
    if ("id" in ref) return byId.has(ref.id) ? ref.id : null;
    if ("email" in ref) return Object.hasOwn(byEmail, ref.email) ? byEmail[ref.email] : null;
    return Object.hasOwn(byUserId, ref.userId) ? byUserId[ref.userId] : null;
  };
};

export type TSurveyInviteContactLabel = { id: string; email: string | null; userId: string | null };

const LABEL_KEYS = ["email", "userId"];

/**
 * How the Invites list names each invite's contact: its email and user ID. Only a contact that has an
 * invite on the survey is read, so a caller who may read the survey learns nothing of other contacts.
 */
export const getSurveyInviteContactLabels = async (
  surveyId: string,
  contactIds: readonly string[]
): Promise<TSurveyInviteContactLabel[]> => {
  const contacts = await prisma.contact.findMany({
    where: { id: { in: [...new Set(contactIds)] }, surveyInvites: { some: { surveyId } } },
    select: {
      id: true,
      attributes: {
        where: { attributeKey: { key: { in: LABEL_KEYS } } },
        select: { value: true, attributeKey: { select: { key: true } } },
      },
    },
  });
  return contacts.map((contact) => {
    const valueOf = (key: string) =>
      contact.attributes.find((attribute) => attribute.attributeKey.key === key)?.value ?? null;
    return { id: contact.id, email: valueOf("email"), userId: valueOf("userId") };
  });
};
