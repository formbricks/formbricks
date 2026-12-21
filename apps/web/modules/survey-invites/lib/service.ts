import "server-only";
import { prisma } from "@formbricks/database";
import type {
  Prisma,
  SurveyInviteCreateManyInput,
  SurveyInviteGetPayload,
  SurveyInviteSelect,
  SurveyInviteSource,
} from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { inlineSurveyEmbeddedFields, selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { hasLogUnsafeCharacters } from "@/lib/utils/strings";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { type TSurveyInviteContactRef, resolveSurveyInviteContacts } from "./contacts";
import {
  type TSurveyInviteEmbeddedData,
  type TSurveyInviteEmbeddedValue,
  planSurveyInviteEmbeddedData,
} from "./embedded-data";
import { SURVEY_INVITES_MAX_ROWS_PER_CREATE, SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH } from "./limits";
import { issueSurveyInviteToken, readSurveyInviteToken } from "./token";

/**
 * The survey invites module (spec 5.1, 5.2): what is stored, reading an invite, and making invites. Listing
 * is in `list.ts`; changing, revoking and deleting in `changes.ts`. The Invites API, its MCP tools and the
 * Create invite step all go through these; none of them writes the table itself.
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
  status: true,
  distributionId: true,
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
  distributions: { where: { isSurveyLink: true }, select: { id: true }, take: 1 },
} satisfies Prisma.SurveySelect;

/** What the module needs of an invite's survey. */
export type TSurveyInviteSurvey = {
  id: string;
  workspaceId: string;
  type: "link" | "app";
  archived: boolean;
  embeddedFields: TLinkedEmbeddedField[];
  elementIds: ReadonlySet<string>;
  /** Its Survey link (ADR 0108): every link survey has one, also after it was switched to an app survey. */
  surveyLinkId: string | null;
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
    surveyLinkId: survey.distributions[0]?.id ?? null,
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
  /**
   * The Link every invite of the call belongs to (ADR 0108). Null only for a workflow's Create invite step
   * saved before distributions, which makes its invites on the survey's Survey link.
   */
  distributionId: string | null;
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
  | { ok: false; reason: "distribution_not_found" }
  | { ok: false; reason: "distribution_not_link" }
  | { ok: false; reason: "distribution_archived" }
  | { ok: false; reason: "contacts_not_entitled" }
  | { ok: false; reason: "invalid_rows"; issues: InvalidParam[] };

const rowPath = (index: number) => `invites[${index}]`;

/** Why an external reference is refused, or null. Refused, never trimmed: a reference is an exact key. */
const externalReferenceIssue = (reference: string, path: string): InvalidParam | null => {
  const name = `${path}.externalReference`;
  const length = Array.from(reference).length;
  if (length < 1 || length > SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH) {
    return {
      name,
      reason: `An external reference is 1 to ${SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH} characters; this one is ${length}.`,
      code: "limit_exceeded",
    };
  }
  // Control characters, line separators and bidirectional overrides: what can fake or reorder text.
  if (hasLogUnsafeCharacters(reference)) {
    return {
      name,
      reason: "An external reference can't contain control characters or bidirectional marks.",
      code: "forbidden_identifier",
    };
  }
  if (reference.trim() !== reference) {
    return {
      name,
      reason: "An external reference can't start or end with a space.",
      code: "forbidden_identifier",
    };
  }
  return null;
};

/** Why an expiry is refused, or null. */
export const expiryProblem = (expiresAt: Date, now: Date): string | null =>
  expiresAt.getTime() > now.getTime() ? null : "The expiry must be later than now.";

/** A row as the create operation would write it, every check passed. */
export type TPlannedSurveyInvite = {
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
  const problem = externalReferenceIssue(reference, path);
  if (problem) return problem;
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

/** Refused: a survey has one invite per external reference, and this one's is on another Link. */
const referenceOnOtherLinkIssue = (index: number): InvalidParam => ({
  name: `${rowPath(index)}.externalReference`,
  reason:
    "Another Link of this survey has an invite with this external reference, and a survey has one invite per external reference.",
  code: "duplicate_identifier",
});

/** The Link an invite belongs to: one made before distributions is its survey's Survey link's. */
const linkOf = (invite: TSurveyInviteRecord, survey: TSurveyInviteSurvey): string | null =>
  invite.distributionId ?? survey.surveyLinkId;

const planRows = async (
  input: TCreateSurveyInvitesInput,
  distributionId: string,
  now: Date
): Promise<{ rows: TPlannedSurveyInvite[]; issues: InvalidParam[] }> => {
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
    referenceIssues[index] === null && row.externalReference !== undefined
      ? (existingByReference.get(row.externalReference) ?? null)
      : null;

  const findContact = await resolveSurveyInviteContacts(
    survey.workspaceId,
    rows.flatMap((row, index) => (row.contact && !existingOf(row, index) ? [row.contact] : []))
  );

  const planned = rows.map((row, index): TPlannedSurveyInvite => {
    const path = rowPath(index);
    const reference = row.externalReference ?? null;
    const referenceProblem = referenceIssues[index];
    if (referenceProblem) issues.push(referenceProblem);
    const existing = existingOf(row, index);
    if (existing && linkOf(existing, survey) !== distributionId) {
      issues.push(referenceOnOtherLinkIssue(index));
    }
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

export type TPlanSurveyInvitesResult =
  | { ok: true; distributionId: string; rows: TPlannedSurveyInvite[] }
  | Exclude<TCreateSurveyInvitesResult, { ok: true }>;

type TLinkCheck =
  | { ok: true; distributionId: string }
  | { ok: false; reason: "distribution_not_found" | "distribution_not_link" | "distribution_archived" };

/**
 * The Link the invites belong to (ADR 0108): a distribution of this survey of type `link` that isn't
 * archived. A draft or paused Link takes invites; whether its own address takes responses doesn't matter.
 */
const checkInviteLink = async (input: TCreateSurveyInvitesInput): Promise<TLinkCheck> => {
  const id = input.distributionId ?? input.survey.surveyLinkId;
  const distribution = id
    ? await prisma.distribution.findFirst({
        where: { id, surveyId: input.survey.id },
        select: { id: true, type: true, status: true },
      })
    : null;
  if (!distribution) return { ok: false, reason: "distribution_not_found" };
  if (distribution.type !== "link") return { ok: false, reason: "distribution_not_link" };
  if (distribution.status === "archived") return { ok: false, reason: "distribution_archived" };
  return { ok: true, distributionId: distribution.id };
};

/**
 * Every check of `createSurveyInvites`, in its order, without writing anything: the row limit, a link
 * survey, not archived, the Link, the contacts licence, then each row (contacts looked up for real). The
 * create operation runs it first; a workflow's Test run runs it alone, to report what it would create
 * (ADR 0049).
 */
export const planSurveyInvites = async (
  input: TCreateSurveyInvitesInput
): Promise<TPlanSurveyInvitesResult> => {
  const now = input.now ?? new Date();
  const maxRows = input.maxRows ?? SURVEY_INVITES_MAX_ROWS_PER_CREATE;

  if (input.rows.length > maxRows) return { ok: false, reason: "too_many_rows", maxRows };
  if (input.survey.type !== "link") return { ok: false, reason: "survey_not_link" };
  if (input.survey.archived) return { ok: false, reason: "survey_archived" };
  const link = await checkInviteLink(input);
  if (!link.ok) return link;
  if (input.rows.some((row) => row.contact) && !(await getIsContactsEnabled(input.organizationId))) {
    return { ok: false, reason: "contacts_not_entitled" };
  }

  const { rows, issues } = await planRows(input, link.distributionId, now);
  if (issues.length > 0) return { ok: false, reason: "invalid_rows", issues };
  return { ok: true, distributionId: link.distributionId, rows };
};

/** The survey's invite for an external reference, or null: what a create with that reference would return. */
export const getSurveyInviteByExternalReference = (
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
 * Every invite of the call belongs to one Link (ADR 0108). A reference whose invite is on another Link of
 * the survey refuses its row, also when a concurrent call made that invite: the reference stays unique per
 * survey, and returning another Link's invite would count it under the wrong channel.
 *
 * Refusals, in this order: the row limit, a survey that is not a link survey, an archived survey, the Link
 * (missing or another survey's, not a Link, archived), the contacts licence when any row names a contact
 * (checked before the rows, so it also refuses a row whose reference already exists), and then every bad
 * row at once.
 */
export const createSurveyInvites = async (
  input: TCreateSurveyInvitesInput
): Promise<TCreateSurveyInvitesResult> => {
  const plan = await planSurveyInvites(input);
  if (!plan.ok) return plan;
  const { rows, distributionId } = plan;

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
      distributionId,
      source: input.source,
      workflowId: input.workflowId ?? null,
    };
  });

  try {
    return { ok: true, invites: await writeSurveyInvites(input, rows, newRows, tokens, distributionId) };
  } catch (error) {
    if (error instanceof ReferenceOnOtherLinkError) {
      return { ok: false, reason: "invalid_rows", issues: error.issues };
    }
    throw error;
  }
};

/** A concurrent call made the reference's invite on another Link: the transaction is rolled back. */
class ReferenceOnOtherLinkError extends Error {
  constructor(readonly issues: InvalidParam[]) {
    super("An external reference has its invite on another Link");
  }
}

const writeSurveyInvites = (
  input: TCreateSurveyInvitesInput,
  rows: TPlannedSurveyInvite[],
  newRows: SurveyInviteCreateManyInput[],
  tokens: (ReturnType<typeof issueSurveyInviteToken> | null)[],
  distributionId: string
): Promise<{ invite: TSurveyInviteRecord; created: boolean }[]> =>
  prisma.$transaction(async (tx) => {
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

    const written = rows.map((row, position) => {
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

    const onOtherLink = rows.flatMap((row, position) => {
      const { invite, created } = written[position];
      return !created && linkOf(invite, input.survey) !== distributionId
        ? [referenceOnOtherLinkIssue(row.index)]
        : [];
    });
    if (onOtherLink.length > 0) throw new ReferenceOnOtherLinkError(onOtherLink);
    return written;
  });

/** One invite of the survey, or null when it doesn't exist or belongs to another survey. */
export const getSurveyInvite = (surveyId: string, inviteId: string): Promise<TSurveyInviteRecord | null> =>
  prisma.surveyInvite.findFirst({ where: { id: inviteId, surveyId }, select: surveyInviteSelect });
