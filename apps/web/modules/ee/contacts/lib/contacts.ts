import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import {
  DatabaseError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import { deleteResponsesInTransaction } from "@/lib/response/delete-responses";
import { getSurvey } from "@/lib/survey/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import {
  whereContactsOfWorkspace,
  withCreatingOrCallerWorkspace,
} from "@/modules/ee/contacts/lib/contact-directory";
import { buildContactSurveyLink } from "@/modules/ee/contacts/lib/contact-survey-link";
import {
  SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE,
  SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE,
} from "@/modules/ee/contacts/lib/personal-link-errors";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { segmentFiltersReadHiddenSurvey } from "@/modules/ee/contacts/segments/lib/helper";
import { getSegment, isSegmentOfWorkspace } from "@/modules/ee/contacts/segments/lib/segments";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { TContact } from "../types/contact";

/** Rows read per query when loading a segment for personal links. */
export const SEGMENT_CONTACTS_PAGE_SIZE = 1000;

const PERSONAL_LINK_ATTRIBUTE_KEYS = ["userId", "firstName", "lastName", "email"];

const selectSegmentContact = {
  id: true,
  createdAt: true,
  attributes: {
    where: {
      attributeKey: {
        key: {
          in: PERSONAL_LINK_ATTRIBUTE_KEYS,
        },
      },
    },
    select: {
      attributeKey: {
        select: {
          key: true,
        },
      },
      value: true,
    },
  },
} satisfies Prisma.ContactSelect;

export const getContactsInSegment = reactCache(async (segmentId: string, workspaceId: string) => {
  try {
    const segment = await getSegment(segmentId);

    // A segment is evaluated against the contacts of its own directory (decision 24).
    if (!segment?.directoryId) {
      return null;
    }

    const segmentFilterToPrismaQueryResult = await segmentFilterToPrismaQuery(
      segment.id,
      segment.filters,
      segment.directoryId,
      workspaceId
    );

    if (!segmentFilterToPrismaQueryResult.ok) {
      return null;
    }

    const { whereClause } = segmentFilterToPrismaQueryResult.data;

    // Read the segment in pages: one `findMany` over a large segment would pull every contact and
    // its attribute rows in a single query (ENG-3796). Each page starts strictly after the last row
    // of the one before, by (`createdAt`, `id`): unlike Prisma's `cursor`, this keeps going when that
    // row is deleted mid-read, and `id` breaks `createdAt` ties so no contact is skipped or repeated.
    const contacts: Prisma.ContactGetPayload<{ select: typeof selectSegmentContact }>[] = [];
    let last: { createdAt: Date; id: string } | undefined;
    for (;;) {
      const page = await prisma.contact.findMany({
        where: last
          ? {
              AND: [
                whereClause,
                {
                  OR: [
                    { createdAt: { lt: last.createdAt } },
                    { createdAt: last.createdAt, id: { lt: last.id } },
                  ],
                },
              ],
            }
          : whereClause,
        select: selectSegmentContact,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: SEGMENT_CONTACTS_PAGE_SIZE,
      });
      contacts.push(...page);
      if (page.length < SEGMENT_CONTACTS_PAGE_SIZE) break;
      last = page.at(-1);
    }

    const contactsWithAttributes = contacts.map((contact) => {
      const attributes = contact.attributes.reduce(
        (acc, attr) => {
          acc[attr.attributeKey.key] = attr.value;
          return acc;
        },
        {} as Record<string, string>
      );
      return {
        contactId: contact.id,
        attributes,
      };
    });

    return contactsWithAttributes;
  } catch (error) {
    logger.error(error, "Failed to get contacts in segment");
    return null;
  }
});

const selectContact = {
  id: true,
  createdAt: true,
  updatedAt: true,
  workspaceId: true,
  attributes: {
    select: {
      value: true,
      valueNumber: true,
      valueDate: true,
      attributeKey: {
        select: {
          key: true,
          name: true,
          dataType: true,
        },
      },
    },
  },
} satisfies Prisma.ContactSelect;

/** Adds the Contacts search (any attribute value, or the id, case-insensitively) to a scope. */
const withContactSearch = (scope: Prisma.ContactWhereInput, search?: string): Prisma.ContactWhereInput => {
  if (!search) return scope;
  return {
    ...scope,
    OR: [
      { attributes: { some: { value: { contains: search, mode: "insensitive" } } } },
      { id: { contains: search, mode: "insensitive" } },
    ],
  };
};

/** The contacts the workspace sees (its contact directory's), optionally searched. */
export const buildContactWhereClause = (workspaceId: string, search?: string): Prisma.ContactWhereInput =>
  withContactSearch({ ...whereContactsOfWorkspace(workspaceId) }, search);

/** The contacts of one contact directory, optionally searched: the same search as the workspace's. */
export const buildDirectoryContactWhereClause = (
  directoryId: string,
  search?: string
): Prisma.ContactWhereInput => withContactSearch({ directoryId }, search);

/**
 * The contact, when it is in the workspace's contact directory; null otherwise, so a caller holding an
 * authorized workspace id cannot read a contact of another directory.
 */
export const getContactInWorkspace = reactCache(
  async (contactId: string, workspaceId: string): Promise<TContact | null> => {
    validateInputs([contactId, ZId], [workspaceId, ZId]);

    try {
      const contact = await prisma.contact.findFirst({
        where: {
          id: contactId,
          ...whereContactsOfWorkspace(workspaceId),
        },
        select: selectContact,
      });
      return contact ? withCreatingOrCallerWorkspace(contact, workspaceId) : null;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

/** Shown by the APIs; the Contacts page translates {@link CONTACT_IN_SHARED_DIRECTORY_ERROR_CODE} instead. */
export const CONTACT_IN_SHARED_DIRECTORY_MESSAGE =
  "This contact is in a contact directory that other workspaces use, or has responses or survey invites in another workspace, so it can't be deleted.";

/**
 * Deleting the contact would also delete its responses, displays and survey invites in the other
 * workspaces: those of the directory's other workspaces, or of a workspace that has left the directory
 * (decision 1).
 */
export class ContactInSharedDirectoryError extends OperationNotAllowedError {
  constructor() {
    super(CONTACT_IN_SHARED_DIRECTORY_MESSAGE);
  }
}

/**
 * Responses of a contact deleted per transaction: the v3 batch delete's and the retention sweep's batch,
 * so one transaction never reads an unbounded number of rows or files.
 */
export const CONTACT_DELETE_RESPONSE_BATCH_SIZE = 100;

/**
 * The contact, when it may be deleted: an unshared directory and no response, display or survey invite
 * elsewhere.
 */
const whereDeletableContact = (contactId: string, workspaceId: string): Prisma.ContactWhereInput => ({
  id: contactId,
  directory: { workspaces: { some: { id: workspaceId }, every: { id: workspaceId } } },
  responses: { none: { survey: { workspaceId: { not: workspaceId } } } },
  displays: { none: { survey: { workspaceId: { not: workspaceId } } } },
  // ADR 0078: the contact's invites go with it, and their responses with them.
  surveyInvites: { none: { survey: { workspaceId: { not: workspaceId } } } },
});

type TContactDeleteBatch<T> =
  | { status: "refused"; drainNowIds: string[] }
  | { status: "more"; drainNowIds: string[] }
  | { status: "deleted"; drainNowIds: string[]; contact: T };

type TReadDeletedContact<T> = (tx: Prisma.TransactionClient, contactId: string) => Promise<T | null>;

/**
 * One transaction of a contact's delete: up to a batch of its responses, through
 * `deleteResponsesInTransaction` like every other response delete, so their email audit entries are marked
 * for erasure and their files and Hub records queued for cleanup (`ON DELETE CASCADE` reaches only
 * Postgres). The contact row goes in the transaction that finds fewer than a batch left, which reads it
 * with `read` under the row lock first (ENG-7746), so what it returns is the contact it deleted.
 */
const deleteContactBatch = <T>(
  contactId: string,
  workspaceId: string,
  read: TReadDeletedContact<T>
): Promise<TContactDeleteBatch<T>> =>
  prisma.$transaction(async (tx): Promise<TContactDeleteBatch<T>> => {
    // A response, display or invite being written for the contact holds a key-share lock on its row until
    // it commits. Waiting for it here means the checks below see that row, so its cascade never deletes it,
    // and no response joins the contact while this transaction runs.
    const lockedRows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Contact" WHERE "id" = ${contactId} FOR UPDATE`;
    // Deleted by a concurrent request since the caller's read: gone, not shared.
    if (lockedRows.length === 0) throw new ResourceNotFoundError("contact", contactId);
    // Re-checked in every batch, before anything is deleted: a workspace joining the directory meanwhile
    // stops the delete.
    const deletable = await tx.contact.findFirst({
      where: whereDeletableContact(contactId, workspaceId),
      select: { id: true },
    });
    if (!deletable) return { status: "refused", drainNowIds: [] };

    const batch = await tx.response.findMany({
      where: { contactId, survey: { workspaceId } },
      select: { id: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: CONTACT_DELETE_RESPONSE_BATCH_SIZE,
    });

    let drainNowIds: string[] = [];
    if (batch.length > 0) {
      const { deletedIds, bySurvey } = await deleteResponsesInTransaction(tx, {
        contactId,
        id: { in: batch.map((row) => row.id) },
        survey: { workspaceId },
      });
      await requestEmailAuditErasureRequired({ responseIds: deletedIds }, tx);
      if (bySurvey.length > 0) {
        const { organizationId } = await tx.workspace.findUniqueOrThrow({
          where: { id: workspaceId },
          select: { organizationId: true },
        });
        ({ drainNowIds } = await enqueueResponsesDeletionCleanups(tx, {
          organizationId,
          workspaceId,
          surveys: bySurvey,
        }));
      }
    }
    if (batch.length === CONTACT_DELETE_RESPONSE_BATCH_SIZE) return { status: "more", drainNowIds };

    // The row is locked and was found deletable above, so it is there to read.
    const contact = await read(tx, contactId);
    if (contact === null) throw new ResourceNotFoundError("contact", contactId);
    const { count } = await tx.contact.deleteMany({ where: whereDeletableContact(contactId, workspaceId) });
    // A refusal here still commits this batch's response deletes, so its cleanups are drained too.
    return count === 0 ? { status: "refused", drainNowIds } : { status: "deleted", drainNowIds, contact };
  });

/**
 * Deletes a contact of the workspace's contact directory (decision 9). Refused with
 * {@link ContactInSharedDirectoryError} when another workspace uses the directory too, or when the
 * contact has a response, display or survey invite in another workspace's survey (one that left the
 * directory), and with `ResourceNotFoundError` when the contact is not in the directory. The share check
 * is part of the delete itself, so a workspace joining the directory meanwhile cannot slip past it.
 *
 * Its responses are deleted first, a batch per transaction ({@link CONTACT_DELETE_RESPONSE_BATCH_SIZE}),
 * each queuing its files and Hub records for cleanup and marking its email audit entries for erasure; the
 * storage cleanups are drained after each commit, as the v3 batch delete does. A refusal can only come
 * before the first batch, unless the directory became shared in the middle of the delete: then the
 * responses already deleted stay deleted (they were the caller's to delete) and the contact stays.
 */
export const deleteContactInWorkspace = async (contactId: string, workspaceId: string): Promise<TContact> => {
  const deleted = await deleteContactOfWorkspace(contactId, workspaceId, (tx, id) =>
    tx.contact.findUnique({ where: { id }, select: selectContact })
  );
  return withCreatingOrCallerWorkspace(deleted, workspaceId);
};

/**
 * {@link deleteContactInWorkspace}, returning the contact as `read` finds it under the delete's lock: the
 * contact the delete removed, for an audit trail, rather than one read before a concurrent write landed.
 * `read` runs in the transaction that deletes the row; null (the contact went meanwhile) is
 * `ResourceNotFoundError`.
 */
export const deleteContactOfWorkspace = async <T>(
  contactId: string,
  workspaceId: string,
  read: TReadDeletedContact<T>
): Promise<T> => {
  validateInputs([contactId, ZId], [workspaceId, ZId]);

  try {
    const inDirectory = await prisma.contact.findFirst({
      where: { id: contactId, ...whereContactsOfWorkspace(workspaceId) },
      select: { id: true },
    });
    if (!inDirectory) throw new ResourceNotFoundError("contact", contactId);

    for (;;) {
      const batch = await deleteContactBatch(contactId, workspaceId, read);
      try {
        await drainDeletionCleanups({ ids: batch.drainNowIds });
      } catch (error) {
        logger.error(
          { ...loggableError(error), workspaceId, contactId },
          "Deferred the deleted contact's response file cleanup to the drain job"
        );
      }
      if (batch.status === "refused") {
        throw new ContactInSharedDirectoryError();
      }
      if (batch.status === "deleted") return batch.contact;
    }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * Personal links to `surveyId` for every contact in `segmentId`, as `actor` asks for them. The list
 * says who is in the segment, so `actor` must be allowed to evaluate its filters (ENG-6870).
 */
/**
 * The contacts of a segment, with their `userId`, `firstName`, `lastName` and `email` attributes, for a
 * survey's workspace: null when the segment doesn't exist or can't be read. Throws a `ValidationError`
 * carrying a stable error code when the caller may not use the segment there. Personal links and the
 * invites "Invite a segment" makes both read a segment through here, so they share its two guards.
 */
export const getSegmentContactsForWorkspace = async (
  segmentId: string,
  workspaceId: string,
  actor: TSurveyActorContext
) => {
  const segment = await getSegment(segmentId);

  if (!segment) {
    return null;
  }

  // Cross-tenant guard: the segment must belong to the directory of the workspace
  // of the survey the caller is authorized against (decision 24: every workspace
  // on a directory shares its segments). Without this, a caller with access to
  // the survey's workspace could pass a `segmentId` from another directory and
  // exfiltrate its contact PII. Mirrors the v2 management API
  // (contact-links/segments) which rejects the same mismatch. The message is a
  // stable error code the client maps to a localized string.
  if (!(await isSegmentOfWorkspace(segment, workspaceId))) {
    throw new ValidationError(SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE);
  }

  // Survey-visibility guard (ENG-6870): the contacts a survey-interaction filter matches are the people
  // who saw, started or completed the surveys it reads, so the caller must see every one of them.
  if (await segmentFiltersReadHiddenSurvey(segment.filters, workspaceId, actor, segment.id)) {
    throw new ValidationError(SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE);
  }

  return getContactsInSegment(segmentId, workspaceId);
};

export const generatePersonalLinks = async (
  surveyId: string,
  segmentId: string,
  actor: TSurveyActorContext,
  expirationDays?: number
) => {
  const survey = await getSurvey(surveyId);

  if (!survey) {
    return null;
  }

  const contactsResult = await getSegmentContactsForWorkspace(segmentId, survey.workspaceId, actor);

  if (!contactsResult) {
    return null;
  }

  // The survey is already loaded, so building a link is pure CPU work: no query per contact.
  const contactLinks = contactsResult.map((contact) => {
    const { contactId, attributes } = contact;

    const surveyUrlResult = buildContactSurveyLink(contactId, survey, expirationDays);

    if (!surveyUrlResult.ok) {
      logger.error(
        { error: surveyUrlResult.error, contactId: contactId, surveyId: surveyId },
        "Failed to generate survey URL for contact"
      );
      return null;
    }

    return {
      contactId,
      attributes,
      surveyUrl: surveyUrlResult.data,
      expirationDays,
    };
  });

  const filteredContactLinks = contactLinks.filter(Boolean);
  return filteredContactLinks;
};
