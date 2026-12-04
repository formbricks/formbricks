import "server-only";
import { prisma } from "@formbricks/database";
import type {
  Prisma,
  SurveyInviteGetPayload,
  SurveyInviteSelect,
  SurveyInviteSource,
  SurveyInviteWhereInput,
} from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { inlineSurveyEmbeddedFields, selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { type TSurveyInviteContactRef, resolveSurveyInviteContacts } from "./contacts";
import {
  type TSurveyInviteEmbeddedData,
  type TSurveyInviteEmbeddedValue,
  planSurveyInviteEmbeddedData,
} from "./embedded-data";
import { SURVEY_INVITES_MAX_ROWS_PER_CREATE, SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH } from "./limits";
import { type TSurveyInviteStatus, getSurveyInviteStatus } from "./status";
import { issueSurveyInviteToken, readSurveyInviteToken } from "./token";

/**
 * The survey invites module (spec 5.1, 5.2): what is stored and every change to it. The Invites API, its
 * MCP tools and the Create invite step all go through here; none of them writes the table itself.
 *
 * It decides nothing about who may act: callers authorize first and hand over a survey they resolved. It
 * writes no audit event either: the API and MCP entry points do, and the Create invite step writes none.
 */

export const surveyInviteSelect = {
  id: true,
  surveyId: true,
  tokenEncrypted: true,
  embeddedData: true,
  contactId: true,
  externalReference: true,
  expiresAt: true,
  openedAt: true,
  startedAt: true,
  completedAt: true,
  revokedAt: true,
  source: true,
  workflowId: true,
  createdAt: true,
  updatedAt: true,
} satisfies SurveyInviteSelect;

/** An invite as the module hands it out: never its token hash or its workspace. */
export type TSurveyInviteRecord = SurveyInviteGetPayload<{ select: typeof surveyInviteSelect }>;

const surveySelect = {
  id: true,
  workspaceId: true,
  type: true,
  archivedAt: true,
  blocks: true,
  embeddedDataLinks: selectSurveyEmbeddedDataLinks,
} satisfies Prisma.SurveySelect;

/** What the module needs of an invite's survey. */
export type TSurveyInviteSurvey = {
  id: string;
  workspaceId: string;
  type: "link" | "app";
  archived: boolean;
  embeddedFields: TLinkedEmbeddedField[];
  elementIds: ReadonlySet<string>;
};

/**
 * The survey invites are made for, or null when it doesn't exist (or isn't in `workspaceId`, when given).
 * Unscoped without a workspace on purpose: the API resolves the workspace from the survey and authorizes
 * it before anything else, answering one 403 whether the survey is missing or someone else's.
 */
export const getSurveyInviteSurvey = async (
  surveyId: string,
  workspaceId?: string
): Promise<TSurveyInviteSurvey | null> => {
  const survey = await prisma.survey.findFirst({
    where: { id: surveyId, ...(workspaceId ? { workspaceId } : {}) },
    select: surveySelect,
  });
  if (!survey) return null;

  return {
    id: survey.id,
    workspaceId: survey.workspaceId,
    type: survey.type,
    archived: survey.archivedAt !== null,
    embeddedFields: inlineSurveyEmbeddedFields(survey) ?? [],
    elementIds: new Set(getElementsFromBlocks(survey.blocks as TSurveyBlock[]).map((element) => element.id)),
  };
};

// ---------------------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------------------

export type TCreateSurveyInviteRow = {
  externalReference?: string;
  embeddedData?: Record<string, TSurveyInviteEmbeddedValue>;
  contact?: TSurveyInviteContactRef;
  expiresAt?: string | Date;
};

export type TCreateSurveyInvitesInput = {
  survey: TSurveyInviteSurvey;
  organizationId: string;
  rows: readonly TCreateSurveyInviteRow[];
  onContactNotFound: "reject" | "createWithoutContact";
  source: SurveyInviteSource;
  workflowId?: string | null;
  /** The row limit of the entry point: 1,000 over REST, 100 over MCP. */
  maxRows?: number;
  now?: Date;
};

export type TCreateSurveyInvitesResult =
  | { ok: true; invites: { invite: TSurveyInviteRecord; created: boolean }[] }
  | { ok: false; reason: "too_many_rows"; maxRows: number }
  | { ok: false; reason: "survey_not_link" }
  | { ok: false; reason: "survey_archived" }
  | { ok: false; reason: "contacts_not_entitled" }
  | { ok: false; reason: "invalid_rows"; issues: InvalidParam[] };

const rowPath = (index: number) => `invites[${index}]`;

/** Control characters (C0, DEL, C1) and the Unicode line and paragraph separators. */
const isControlCharacter = (codePoint: number): boolean =>
  codePoint <= 0x1f ||
  (codePoint >= 0x7f && codePoint <= 0x9f) ||
  codePoint === 0x2028 ||
  codePoint === 0x2029;

/** Why an external reference is refused, or null. Refused, never trimmed: a reference is an exact key. */
const externalReferenceProblem = (reference: string): string | null => {
  const length = [...reference].length;
  if (length < 1 || length > SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH) {
    return `An external reference is 1 to ${SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH} characters; this one is ${length}.`;
  }
  if ([...reference].some((character) => isControlCharacter(character.codePointAt(0) ?? 0))) {
    return "An external reference can't contain control characters.";
  }
  if (reference.trim() !== reference) return "An external reference can't start or end with a space.";
  return null;
};

/** Why an expiry is refused, or null. */
export const expiryProblem = (expiresAt: Date, now: Date): string | null =>
  expiresAt.getTime() > now.getTime() ? null : "The expiry must be later than now.";

type TPlannedRow = {
  index: number;
  externalReference: string | null;
  embeddedData: TSurveyInviteEmbeddedData;
  contactId: string | null;
  expiresAt: Date | null;
  /**
   * The invite the row's external reference already has, or null. Its values are the row's: the row's own
   * are ignored, unchecked, so a retry after the survey changed still returns the invite (spec 5.2).
   */
  existing: TSurveyInviteRecord | null;
};

/** The reference's problem as an issue, or one naming the earlier row with the same reference, or null. */
const referenceIssue = (
  reference: string,
  index: number,
  firstRowOfReference: Map<string, number>
): InvalidParam | null => {
  const path = rowPath(index);
  const problem = externalReferenceProblem(reference);
  if (problem) return { name: `${path}.externalReference`, reason: problem, code: "limit_exceeded" };
  const first = firstRowOfReference.get(reference);
  if (first === undefined) {
    firstRowOfReference.set(reference, index);
    return null;
  }
  // Inside one call the same reference is never a retry: name both rows.
  return {
    name: `${path}.externalReference`,
    reason: `Row ${first} has the same external reference; one call can't name an occasion twice.`,
    code: "duplicate_identifier",
    conflictsWith: `${rowPath(first)}.externalReference`,
  };
};

const planRows = async (
  input: TCreateSurveyInvitesInput,
  now: Date
): Promise<{ rows: TPlannedRow[]; issues: InvalidParam[] }> => {
  const { survey, rows, onContactNotFound } = input;
  const issues: InvalidParam[] = [];
  const firstRowOfReference = new Map<string, number>();
  // First, so the rows whose reference already has an invite are known before anything else is checked.
  const referenceIssues = rows.map((row, index) =>
    row.externalReference === undefined
      ? null
      : referenceIssue(row.externalReference, index, firstRowOfReference)
  );

  const knownReferences = [...firstRowOfReference.keys()];
  const existingInvites =
    knownReferences.length === 0
      ? []
      : await prisma.surveyInvite.findMany({
          where: { surveyId: survey.id, externalReference: { in: knownReferences } },
          select: surveyInviteSelect,
        });
  const existingByReference = new Map(existingInvites.map((invite) => [invite.externalReference, invite]));
  const existingOf = (row: TCreateSurveyInviteRow, index: number) =>
    (referenceIssues[index] === null &&
      row.externalReference !== undefined &&
      existingByReference.get(row.externalReference)) ||
    null;

  const findContact = await resolveSurveyInviteContacts(
    survey.workspaceId,
    rows.flatMap((row, index) => (row.contact && !existingOf(row, index) ? [row.contact] : []))
  );

  const planned = rows.map((row, index): TPlannedRow => {
    const path = rowPath(index);
    const reference = row.externalReference ?? null;
    const referenceProblem = referenceIssues[index];
    if (referenceProblem) issues.push(referenceProblem);
    const existing = existingOf(row, index);
    if (existing) {
      return {
        index,
        externalReference: reference,
        embeddedData: existing.embeddedData as TSurveyInviteEmbeddedData,
        contactId: existing.contactId,
        expiresAt: existing.expiresAt,
        existing,
      };
    }

    const embedded = planSurveyInviteEmbeddedData({
      embeddedFields: survey.embeddedFields,
      elementIds: survey.elementIds,
      incoming: row.embeddedData ?? {},
      path: `${path}.embeddedData`,
    });
    issues.push(...embedded.issues);

    const expiresAt = row.expiresAt === undefined ? null : new Date(row.expiresAt);
    const expiry = expiresAt ? expiryProblem(expiresAt, now) : null;
    if (expiry) issues.push({ name: `${path}.expiresAt`, reason: expiry });

    let contactId: string | null = null;
    if (row.contact) {
      contactId = findContact(row.contact);
      if (contactId === null && onContactNotFound === "reject") {
        issues.push({
          name: `${path}.contact`,
          reason:
            "No contact in this workspace's contact directory matches. Send onContactNotFound: createWithoutContact to make the invite without one.",
          code: "invalid_reference",
        });
      }
    }

    return {
      index,
      externalReference: reference,
      embeddedData: embedded.values,
      contactId,
      expiresAt,
      existing: null,
    };
  });

  return { rows: planned, issues };
};

/** A row as the create operation would write it, every check passed. */
export type TPlannedSurveyInvite = TPlannedRow;

export type TPlanSurveyInvitesResult =
  | { ok: true; rows: TPlannedSurveyInvite[] }
  | Exclude<TCreateSurveyInvitesResult, { ok: true }>;

/**
 * Every check of `createSurveyInvites`, in its order, without writing anything: the row limit, a link
 * survey, not archived, the contacts licence, then each row (contacts looked up for real). The create
 * operation runs it first; a workflow's Test run runs it alone, to report what it would create (ADR 0049).
 */
export const planSurveyInvites = async (
  input: TCreateSurveyInvitesInput
): Promise<TPlanSurveyInvitesResult> => {
  const now = input.now ?? new Date();
  const maxRows = input.maxRows ?? SURVEY_INVITES_MAX_ROWS_PER_CREATE;

  if (input.rows.length > maxRows) return { ok: false, reason: "too_many_rows", maxRows };
  if (input.survey.type !== "link") return { ok: false, reason: "survey_not_link" };
  if (input.survey.archived) return { ok: false, reason: "survey_archived" };
  if (input.rows.some((row) => row.contact) && !(await getIsContactsEnabled(input.organizationId))) {
    return { ok: false, reason: "contacts_not_entitled" };
  }

  const { rows, issues } = await planRows(input, now);
  if (issues.length > 0) return { ok: false, reason: "invalid_rows", issues };
  return { ok: true, rows };
};

/** The survey's invite for an external reference, or null: what a create with that reference would return. */
export const getSurveyInviteByExternalReference = async (
  surveyId: string,
  externalReference: string
): Promise<TSurveyInviteRecord | null> =>
  prisma.surveyInvite.findFirst({ where: { surveyId, externalReference }, select: surveyInviteSelect });

/**
 * The tokens of the workspace's invites among `inviteIds`, by invite id, in plaintext; an invite that
 * no longer exists (or is another workspace's) is absent. For a workflow run that puts an invite link
 * back where it only kept the invite's ID (ADR 0081).
 */
export const getSurveyInviteTokens = async (
  workspaceId: string,
  inviteIds: readonly string[]
): Promise<Map<string, string>> => {
  if (inviteIds.length === 0) return new Map();
  const invites = await prisma.surveyInvite.findMany({
    where: { id: { in: [...new Set(inviteIds)] }, workspaceId },
    select: { id: true, tokenEncrypted: true },
  });
  return new Map(invites.map((invite) => [invite.id, readSurveyInviteToken(invite.tokenEncrypted)]));
};

/**
 * Make 1 to `maxRows` invites, all or nothing (ADR 0075). Every new row is checked before any is written,
 * and all of them are written in one transaction.
 *
 * A row whose external reference already has an invite on the survey returns that invite unchanged with
 * `created: false`, and the row's other values are ignored, unchecked (spec 5.2): a retry after the survey
 * changed still gets its invite. Also when another call makes it at the same moment: the insert skips a row
 * the unique rule on (survey, external reference) refuses, waiting for a concurrent insert of the same
 * reference to commit or roll back, and the rows it skipped are then read back. Nothing checks first and
 * writes second.
 *
 * Refusals, in this order: the row limit, a survey that is not a link survey, an archived survey, the
 * contacts licence when any row names a contact (checked before the rows, so it also refuses a row whose
 * reference already exists), and then every bad row at once.
 */
export const createSurveyInvites = async (
  input: TCreateSurveyInvitesInput
): Promise<TCreateSurveyInvitesResult> => {
  const plan = await planSurveyInvites(input);
  if (!plan.ok) return plan;
  const { rows } = plan;

  // A row whose reference already had an invite when it was checked is not inserted; it is read back below.
  const tokens = rows.map((row) => (row.existing ? null : issueSurveyInviteToken()));

  const newRows = rows.flatMap((row, position) => {
    const token = tokens[position];
    if (!token) return [];
    return {
      surveyId: input.survey.id,
      workspaceId: input.survey.workspaceId,
      tokenHash: token.hash,
      tokenEncrypted: token.encrypted,
      embeddedData: row.embeddedData,
      contactId: row.contactId,
      externalReference: row.externalReference,
      expiresAt: row.expiresAt,
      source: input.source,
      workflowId: input.workflowId ?? null,
    };
  });

  const written = await prisma.$transaction(async (tx) => {
    const inserted =
      newRows.length === 0
        ? []
        : await tx.surveyInvite.createManyAndReturn({
            data: newRows,
            skipDuplicates: true,
            select: { ...surveyInviteSelect, tokenHash: true },
          });

    const insertedByHash = new Map(inserted.map(({ tokenHash, ...invite }) => [tokenHash, invite]));
    const madeOf = (position: number) => {
      const token = tokens[position];
      return token ? insertedByHash.get(token.hash) : undefined;
    };
    const skippedReferences = rows
      .filter((row, position) => !madeOf(position) && row.externalReference !== null)
      .map((row) => row.externalReference as string);
    const existing =
      skippedReferences.length === 0
        ? []
        : await tx.surveyInvite.findMany({
            where: { surveyId: input.survey.id, externalReference: { in: skippedReferences } },
            select: surveyInviteSelect,
          });
    const existingByReference = new Map(existing.map((invite) => [invite.externalReference, invite]));

    return rows.map((row, position) => {
      const made = madeOf(position);
      if (made) return { invite: made, created: true };
      const found =
        row.externalReference === null ? undefined : existingByReference.get(row.externalReference);
      // A skipped row with no invite under its reference was skipped for its token hash (a 131-bit
      // collision), or its invite was deleted since it was checked. Failing the whole transaction keeps
      // the call all or nothing.
      if (!found) throw new Error("A survey invite row was skipped without an existing invite to return");
      return { invite: found, created: false };
    });
  });

  return { ok: true, invites: written };
};

// ---------------------------------------------------------------------------------------------------------
// Read and list
// ---------------------------------------------------------------------------------------------------------

/** One invite of the survey, or null when it doesn't exist or belongs to another survey. */
export const getSurveyInvite = (surveyId: string, inviteId: string): Promise<TSurveyInviteRecord | null> =>
  prisma.surveyInvite.findFirst({ where: { id: inviteId, surveyId }, select: surveyInviteSelect });

export type TSurveyInviteListFilter = {
  surveyId: string;
  statuses?: readonly TSurveyInviteStatus[];
  externalReferences?: readonly string[];
  contactId?: string;
  workflowId?: string;
  createdAtGte?: Date;
  createdAtGt?: Date;
  createdAtLte?: Date;
  createdAtLt?: Date;
};

/** The condition for one status: the order of ADR 0069 as columns, `expired` against `now`. */
const statusWhere = (status: TSurveyInviteStatus, now: Date): SurveyInviteWhereInput => {
  const live = { completedAt: null, revokedAt: null };
  const notExpired = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  switch (status) {
    case "completed":
      return { completedAt: { not: null } };
    case "revoked":
      return { completedAt: null, revokedAt: { not: null } };
    case "expired":
      return { ...live, expiresAt: { lte: now } };
    case "started":
      return { ...live, ...notExpired, startedAt: { not: null } };
    case "opened":
      return { ...live, ...notExpired, startedAt: null, openedAt: { not: null } };
    case "created":
      return { ...live, ...notExpired, startedAt: null, openedAt: null };
  }
};

const listWhere = (filter: TSurveyInviteListFilter, now: Date): SurveyInviteWhereInput => ({
  surveyId: filter.surveyId,
  ...(filter.externalReferences ? { externalReference: { in: [...filter.externalReferences] } } : {}),
  ...(filter.contactId ? { contactId: filter.contactId } : {}),
  ...(filter.workflowId ? { workflowId: filter.workflowId } : {}),
  createdAt: {
    ...(filter.createdAtGte ? { gte: filter.createdAtGte } : {}),
    ...(filter.createdAtGt ? { gt: filter.createdAtGt } : {}),
    ...(filter.createdAtLte ? { lte: filter.createdAtLte } : {}),
    ...(filter.createdAtLt ? { lt: filter.createdAtLt } : {}),
  },
  ...(filter.statuses ? { OR: filter.statuses.map((status) => statusWhere(status, now)) } : {}),
});

/**
 * One page of a survey's invites, keyset-paginated on (creation time, id), and the total when asked for.
 * Returns `limit + 1` rows at most, so the caller can tell whether another page follows.
 */
export const listSurveyInvites = async ({
  filter,
  direction,
  limit,
  after,
  includeTotalCount,
  now,
}: {
  filter: TSurveyInviteListFilter;
  direction: "asc" | "desc";
  limit: number;
  after: { createdAt: Date; id: string } | null;
  includeTotalCount: boolean;
  now: Date;
}): Promise<{ rows: TSurveyInviteRecord[]; totalCount: number | null }> => {
  const where = listWhere(filter, now);
  const beyond = direction === "desc" ? "lt" : "gt";
  const page: SurveyInviteWhereInput = after
    ? {
        AND: [
          where,
          {
            OR: [
              { createdAt: { [beyond]: after.createdAt } },
              { createdAt: after.createdAt, id: { [beyond]: after.id } },
            ],
          },
        ],
      }
    : where;

  const [rows, totalCount] = await Promise.all([
    prisma.surveyInvite.findMany({
      where: page,
      orderBy: [{ createdAt: direction }, { id: direction }],
      take: limit + 1,
      select: surveyInviteSelect,
    }),
    includeTotalCount ? prisma.surveyInvite.count({ where }) : Promise.resolve(null),
  ]);

  return { rows, totalCount };
};

// ---------------------------------------------------------------------------------------------------------
// Update, revoke, delete
// ---------------------------------------------------------------------------------------------------------

/** What can't change in the invite's current state (ADR 0069). */
export type TSurveyInviteStateRefusal = {
  ok: false;
  reason: "invalid_state";
  status: TSurveyInviteStatus;
  field: "embeddedData" | "expiresAt" | "revoke" | "delete";
};

export type TUpdateSurveyInviteResult =
  | {
      ok: true;
      invite: TSurveyInviteRecord;
      before: TSurveyInviteRecord;
      changedEmbeddedDataFields: string[];
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid_input"; issues: InvalidParam[] }
  | TSurveyInviteStateRefusal;

/** Embedded Data can change while the invite was never opened and is not revoked, also when expired. */
const embeddedDataLocked = (invite: TSurveyInviteRecord): boolean =>
  invite.openedAt !== null ||
  invite.startedAt !== null ||
  invite.completedAt !== null ||
  invite.revokedAt !== null;

/** The expiry can change until the invite is completed or revoked. */
const expiryLocked = (invite: TSurveyInviteRecord): boolean =>
  invite.completedAt !== null || invite.revokedAt !== null;

/**
 * Change an invite's Embedded Data (merged: a named field is set, `null` removes it) and expiry, both or
 * neither. The invite's row is locked for the check and the write, so the first open, which writes
 * `openedAt` on the same row, either comes first and the change is refused, or waits for it.
 */
export const updateSurveyInvite = ({
  survey,
  inviteId,
  patch,
  now = new Date(),
}: {
  survey: TSurveyInviteSurvey;
  inviteId: string;
  patch: {
    embeddedData?: Record<string, TSurveyInviteEmbeddedValue | null>;
    expiresAt?: string | Date | null;
  };
  now?: Date;
}): Promise<TUpdateSurveyInviteResult> =>
  prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "SurveyInvite" WHERE "id" = ${inviteId} AND "surveyId" = ${survey.id} FOR UPDATE`;
    if (locked.length === 0) return { ok: false, reason: "not_found" } as const;

    const before = await tx.surveyInvite.findUniqueOrThrow({
      where: { id: inviteId },
      select: surveyInviteSelect,
    });
    const status = getSurveyInviteStatus(before, now);

    if (patch.embeddedData !== undefined && embeddedDataLocked(before)) {
      return { ok: false, reason: "invalid_state", status, field: "embeddedData" } as const;
    }
    if (patch.expiresAt !== undefined && expiryLocked(before)) {
      return { ok: false, reason: "invalid_state", status, field: "expiresAt" } as const;
    }

    const issues: InvalidParam[] = [];
    const embedded =
      patch.embeddedData === undefined
        ? null
        : planSurveyInviteEmbeddedData({
            embeddedFields: survey.embeddedFields,
            elementIds: survey.elementIds,
            incoming: patch.embeddedData,
            stored: before.embeddedData,
            path: "embeddedData",
          });
    if (embedded) issues.push(...embedded.issues);

    const expiresAt =
      patch.expiresAt === undefined || patch.expiresAt === null ? patch.expiresAt : new Date(patch.expiresAt);
    const expiry = expiresAt ? expiryProblem(expiresAt, now) : null;
    if (expiry) issues.push({ name: "expiresAt", reason: expiry });

    if (issues.length > 0) return { ok: false, reason: "invalid_input", issues } as const;

    const invite = await tx.surveyInvite.update({
      where: { id: inviteId },
      data: {
        ...(embedded ? { embeddedData: embedded.values } : {}),
        ...(expiresAt === undefined ? {} : { expiresAt }),
      },
      select: surveyInviteSelect,
    });

    return { ok: true, invite, before, changedEmbeddedDataFields: embedded?.changedFields ?? [] } as const;
  });

export type TRevokeSurveyInviteResult =
  | { ok: true; invite: TSurveyInviteRecord; revoked: boolean }
  | { ok: false; reason: "not_found" }
  | TSurveyInviteStateRefusal;

/**
 * End an invite: a created, opened, started or expired invite gets `revokedAt`. A repeat changes nothing
 * and says so (`revoked: false`); a completed invite is refused. The condition is the write's own `WHERE`,
 * so a response finishing at the same moment either wins or is refused at its next save.
 */
export const revokeSurveyInvite = async ({
  surveyId,
  inviteId,
  now = new Date(),
}: {
  surveyId: string;
  inviteId: string;
  now?: Date;
}): Promise<TRevokeSurveyInviteResult> => {
  const { count } = await prisma.surveyInvite.updateMany({
    where: { id: inviteId, surveyId, revokedAt: null, completedAt: null },
    data: { revokedAt: now },
  });

  const invite = await getSurveyInvite(surveyId, inviteId);
  if (!invite) return { ok: false, reason: "not_found" };
  if (count === 1) return { ok: true, invite, revoked: true };
  if (invite.completedAt !== null) {
    return {
      ok: false,
      reason: "invalid_state",
      status: getSurveyInviteStatus(invite, now),
      field: "revoke",
    };
  }
  return { ok: true, invite, revoked: false };
};

export type TDeleteSurveyInviteResult =
  | { ok: true; invite: TSurveyInviteRecord }
  | { ok: false; reason: "not_found" }
  | TSurveyInviteStateRefusal;

/**
 * Remove an invite that has no response (ADR 0078): created, opened, expired or revoked, also on an
 * archived survey. An invite with a response is refused; deleting the response takes the invite with it.
 */
export const deleteSurveyInvite = async ({
  surveyId,
  inviteId,
  now = new Date(),
}: {
  surveyId: string;
  inviteId: string;
  now?: Date;
}): Promise<TDeleteSurveyInviteResult> => {
  const invite = await getSurveyInvite(surveyId, inviteId);
  if (!invite) return { ok: false, reason: "not_found" };

  const { count } = await prisma.surveyInvite.deleteMany({
    where: { id: inviteId, surveyId, startedAt: null, completedAt: null, response: { is: null } },
  });
  if (count === 1) return { ok: true, invite };

  const current = await getSurveyInvite(surveyId, inviteId);
  if (!current) return { ok: false, reason: "not_found" };
  return { ok: false, reason: "invalid_state", status: getSurveyInviteStatus(current, now), field: "delete" };
};
