import "server-only";
import type { CreativeUncheckedUpdateManyInput, Prisma } from "@formbricks/database/prisma";
import type { TAuditEventInput } from "@/modules/ee/audit-logs/lib/handler";

/**
 * The survey side of a creative's Destination (ENG-3868). A survey's **linked creatives** — the
 * non-archived creatives whose Destination it is — hold it: while one exists, the survey can't be
 * deleted, restricted, or turned single-use or PIN-protected. Archived creatives never hold a survey;
 * a change that needs the survey gone or restricted unlinks them, and the 30-day archive purge unlinks
 * every creative.
 *
 * Every read and write here runs on the client it is given, so a caller checks and unlinks inside the
 * transaction that holds the survey's lock — the lock a creative write takes when it links the survey
 * (`lockDestinationSurvey` in `repository.ts`).
 */

type TCreativeClient = Pick<Prisma.TransactionClient, "creative">;
type TPopupReadClient = Pick<Prisma.TransactionClient, "$queryRaw">;

type TSurveyRef = Readonly<{ surveyId: string; workspaceId: string }>;

export type TLinkedCreative = Readonly<{ id: string; name: string }>;

/**
 * The most creatives one read returns. Naming a survey's linked creatives (a 409, a blocker list) stops
 * here: a refusal needs only one, and nobody acts on more names than this. The unlink reads in pages of
 * this size until none are left, so it never stops short.
 */
export const LINKED_CREATIVES_READ_LIMIT = 250;

/**
 * The most pages one unlink clears: 40 × 250 = 10 000 creatives on one survey, orders of magnitude past
 * any real workspace. A survey with more makes the unlink throw, rolling back the caller's transaction,
 * rather than loop on unbounded or leave creatives pointing at a survey that is going away.
 */
export const MAX_UNLINK_PAGES = 40;

const BY_NAME = [{ name: "asc" as const }, { id: "asc" as const }];

/** The survey's linked creatives, by name: the first `LINKED_CREATIVES_READ_LIMIT` of them. */
export const findLinkedCreatives = (
  client: TCreativeClient,
  { surveyId, workspaceId }: TSurveyRef
): Promise<TLinkedCreative[]> =>
  client.creative.findMany({
    where: { surveyId, workspaceId, archivedAt: null },
    select: { id: true, name: true },
    orderBy: BY_NAME,
    take: LINKED_CREATIVES_READ_LIMIT,
  });

/** Whether the survey has any linked creative: what lets an app survey publish without a trigger. */
export const hasLinkedCreatives = async (
  client: TCreativeClient,
  { surveyId, workspaceId }: TSurveyRef
): Promise<boolean> =>
  (await client.creative.findFirst({
    where: { surveyId, workspaceId, archivedAt: null },
    select: { id: true },
  })) !== null;

/**
 * Clears the Destination of the survey's archived creatives, or of all of them, and returns what it
 * unlinked so the caller can audit it once the transaction commits. Status is left alone: it records
 * the author's intent, and a creative left without the Destination it needs says so in its warnings
 * (and comes back from a restore as a Draft).
 */
export const unlinkSurveyCreatives = (
  tx: TCreativeClient,
  { surveyId, workspaceId, include }: TSurveyRef & Readonly<{ include: "archived" | "all" }>
): Promise<TLinkedCreative[]> =>
  unlinkInPages(
    tx,
    { surveyId, workspaceId, ...(include === "archived" && { archivedAt: { not: null } }) },
    { surveyId: null },
    `Survey ${surveyId}`
  );

/**
 * Clears `clear` on every creative `where` matches, a page of `LINKED_CREATIVES_READ_LIMIT` at a time, and
 * returns them all for their audit entries. More than `MAX_UNLINK_PAGES` pages throws, rolling back the
 * caller's transaction, rather than loop on unbounded or leave some creatives linked.
 */
const unlinkInPages = async (
  tx: TCreativeClient,
  where: Prisma.CreativeWhereInput,
  clear: CreativeUncheckedUpdateManyInput,
  owner: string
): Promise<TLinkedCreative[]> => {
  const unlinked: TLinkedCreative[] = [];
  // Each page is unlinked before the next read, so that read only finds the rest: the loop ends after
  // ceil(linked / limit) passes with every creative unlinked, each returned for its audit entry. One read
  // past the ceiling tells exactly that many apart from more.
  for (let pageIndex = 0; pageIndex <= MAX_UNLINK_PAGES; pageIndex++) {
    const page = await tx.creative.findMany({
      where,
      select: { id: true, name: true },
      orderBy: BY_NAME,
      take: LINKED_CREATIVES_READ_LIMIT,
    });
    if (page.length === 0) return unlinked;
    if (pageIndex === MAX_UNLINK_PAGES) break;

    await tx.creative.updateMany({ where: { ...where, id: { in: page.map(({ id }) => id) } }, data: clear });
    unlinked.push(...page);
    if (page.length < LINKED_CREATIVES_READ_LIMIT) return unlinked;
  }
  throw new Error(
    `${owner} has more than ${MAX_UNLINK_PAGES * LINKED_CREATIVES_READ_LIMIT} creatives to unlink`
  );
};

/** Who made the survey-side change: the request's own audit entry, or the system for the purge. */
type TSurveySideAuditActor = Omit<
  TAuditEventInput,
  "action" | "targetType" | "targetId" | "status" | "oldObject" | "newObject"
>;

/**
 * One audit entry per creative a survey-side change wrote: the same actor and request as the change
 * itself, recorded as an update of the one column it changed.
 */
const toCreativeUpdateAuditEvents = (
  actor: TSurveySideAuditActor,
  creativeIds: readonly string[],
  change: Readonly<{ oldObject: Record<string, unknown>; newObject: Record<string, unknown> }>
): TAuditEventInput[] =>
  creativeIds.map((id) => ({
    ...actor,
    // The change's own eventId correlates a failure; these entries are only written for a success.
    eventId: undefined,
    action: "updated",
    targetType: "creative",
    targetId: id,
    status: "success",
    ...change,
  }));

/** The creatives a survey-side change unlinked: their Destination updated to nothing. */
export const toUnlinkedCreativeAuditEvents = (
  actor: TSurveySideAuditActor,
  surveyId: string,
  creatives: readonly TLinkedCreative[]
): TAuditEventInput[] =>
  toCreativeUpdateAuditEvents(
    actor,
    creatives.map(({ id }) => id),
    { oldObject: { surveyId }, newObject: { surveyId: null } }
  );

/** The creatives a resume kept paused (`POST /api/v3/creatives/pause`): their status updated to paused. */
export const toPausedCreativeAuditEvents = (
  actor: TSurveySideAuditActor,
  creativeIds: readonly string[]
): TAuditEventInput[] =>
  toCreativeUpdateAuditEvents(actor, creativeIds, {
    oldObject: { status: "inProgress" },
    newObject: { status: "paused" },
  });

/**
 * A change to a survey refused because linked creatives use it (409). `linkType` is turning an Intercept
 * survey into a Link survey, refused only while a Pop-up shows it: a Pop-up holds Intercept surveys only,
 * while a feedback button or banner opens a Link survey in a new tab.
 */
export type TLinkedCreativesBlockedChange = "delete" | "singleUse" | "pin" | "linkType";

type TDestinationSettings = Readonly<{
  singleUse?: Readonly<{ enabled: boolean }> | null;
  pin?: string | null;
}>;

/**
 * The setting a survey save turns on that a creative's Destination can't have — single-use links or a
 * PIN (email verification is fine) — or `null`. Only a change counts: a save that keeps a setting as it
 * was checks nothing.
 */
export const getDestinationSettingTurnedOn = (
  current: TDestinationSettings,
  next: TDestinationSettings
): Extract<TLinkedCreativesBlockedChange, "singleUse" | "pin"> | null => {
  if (!current.singleUse?.enabled && next.singleUse?.enabled) return "singleUse";
  if (!current.pin && next.pin) return "pin";
  return null;
};

/** Refuses `change` while linked creatives open the survey. */
export const assertNoLinkedCreatives = async (
  client: TCreativeClient,
  survey: TSurveyRef,
  change: TLinkedCreativesBlockedChange
): Promise<void> => {
  const creatives = await findLinkedCreatives(client, survey);
  if (creatives.length > 0) throw new SurveyLinkedCreativesError(change, creatives);
};

/**
 * Whether a survey save turns an Intercept survey into a Link survey. A save that leaves `type` out keeps
 * the stored one.
 */
export const isTurningIntoLinkSurvey = (
  current: Readonly<{ type: string }>,
  next: Readonly<{ type?: string | null }>
): boolean => current.type === "app" && next.type === "link";

/**
 * The non-archived Pop-ups that show the survey in their Survey item, by name: the first
 * `LINKED_CREATIVES_READ_LIMIT` of them. A Pop-up whose Button opens the survey links it too but doesn't
 * show it, so the stored content tells them apart, in the query, before the limit.
 */
export const findPopupsShowingSurvey = (
  client: TPopupReadClient,
  { surveyId, workspaceId }: TSurveyRef
): Promise<TLinkedCreative[]> =>
  client.$queryRaw<TLinkedCreative[]>`
    SELECT "id", "name" FROM "Creative"
    WHERE "surveyId" = ${surveyId}
      AND "workspaceId" = ${workspaceId}
      AND "archivedAt" IS NULL
      AND "type" = 'popup'
      AND jsonb_path_exists("content", '$.sections[*].items[*] ? (@.type == "survey")')
    ORDER BY "name" ASC, "id" ASC
    LIMIT ${LINKED_CREATIVES_READ_LIMIT}`;

/** Whether the survey is stored as an Intercept survey: read under the lock, inside the save's transaction. */
export const isStoredAsAppSurvey = async (
  client: Pick<Prisma.TransactionClient, "survey">,
  { surveyId, workspaceId }: TSurveyRef
): Promise<boolean> =>
  (await client.survey.findFirst({ where: { id: surveyId, workspaceId }, select: { type: true } }))?.type ===
  "app";

/** Refuses turning the survey into a Link survey while a Pop-up shows it. */
export const assertNoPopupsShowingSurvey = async (
  client: TPopupReadClient,
  survey: TSurveyRef
): Promise<void> => {
  const popups = await findPopupsShowingSurvey(client, survey);
  if (popups.length > 0) throw new SurveyLinkedCreativesError("linkType", popups);
};

const BLOCKED_CHANGE_LABELS: Readonly<Record<TLinkedCreativesBlockedChange, string>> = {
  delete: "This survey can't be deleted while creatives open or show it",
  singleUse: "Single-use links can't be turned on while creatives open or show this survey",
  pin: "A PIN can't be set while creatives open or show this survey",
  linkType: "This survey can't become a link survey while Pop-ups show it",
};

const BLOCKED_CHANGE_HINTS: Readonly<Record<TLinkedCreativesBlockedChange, string>> = {
  delete: "Delete them first.",
  singleUse: "Delete them first.",
  pin: "Delete them first.",
  linkType: "Pick another survey for them, or delete them, first.",
};

/**
 * Refuses a change to a survey that its linked creatives would not survive, naming them. A 409: the
 * request is fine, the survey's state isn't. The message tells the author to delete the creatives (or,
 * for a Pop-up that shows it, to pick another survey): pausing or closing one keeps its link. Listed
 * in `EXPECTED_ERROR_NAMES`, so server actions and the v1 API surface its message.
 */
export class SurveyLinkedCreativesError extends Error {
  readonly statusCode = 409;

  constructor(
    readonly blockedChange: TLinkedCreativesBlockedChange,
    readonly creatives: readonly TLinkedCreative[]
  ) {
    const names = creatives.map(({ id, name }) => `"${name}" (${id})`).join(", ");
    super(`${BLOCKED_CHANGE_LABELS[blockedChange]}: ${names}. ${BLOCKED_CHANGE_HINTS[blockedChange]}`);
    this.name = "SurveyLinkedCreativesError";
  }
}

/**
 * The Pop-up side of an opener's Destination, built like the survey side above: a Pop-up's **openers**,
 * the non-archived feedback buttons and banners whose Destination it is, keep it from being deleted
 * (409, naming them). Archived openers never hold it: the delete unlinks them in its transaction.
 */
type TPopupRef = Readonly<{ popupId: string; workspaceId: string }>;

/** The Pop-up's non-archived openers, by name: the first `LINKED_CREATIVES_READ_LIMIT` of them. */
export const findPopupOpeners = (
  client: TCreativeClient,
  { popupId, workspaceId }: TPopupRef
): Promise<TLinkedCreative[]> =>
  client.creative.findMany({
    where: { popupId, workspaceId, archivedAt: null },
    select: { id: true, name: true },
    orderBy: BY_NAME,
    take: LINKED_CREATIVES_READ_LIMIT,
  });

/**
 * Clears the Destination of the Pop-up's archived openers and returns them, for their audit entries:
 * bounded like `unlinkSurveyCreatives`, throwing past `MAX_UNLINK_PAGES` pages.
 */
export const unlinkArchivedPopupOpeners = (
  tx: TCreativeClient,
  { popupId, workspaceId }: TPopupRef
): Promise<TLinkedCreative[]> =>
  unlinkInPages(
    tx,
    { popupId, workspaceId, archivedAt: { not: null } },
    { popupId: null },
    `Pop-up ${popupId}`
  );

/** The archived openers a Pop-up delete unlinked: their Destination updated to nothing. */
export const toUnlinkedPopupOpenerAuditEvents = (
  actor: TSurveySideAuditActor,
  popupId: string,
  creatives: readonly TLinkedCreative[]
): TAuditEventInput[] =>
  toCreativeUpdateAuditEvents(
    actor,
    creatives.map(({ id }) => id),
    { oldObject: { popupId }, newObject: { popupId: null } }
  );

/**
 * A Pop-up delete refused because feedback buttons or banners open it (409), naming them. The author
 * deletes them or points them elsewhere first: pausing or closing one keeps its link.
 */
export class PopupLinkedCreativesError extends Error {
  readonly statusCode = 409;

  constructor(readonly creatives: readonly TLinkedCreative[]) {
    const names = creatives.map(({ id, name }) => `"${name}" (${id})`).join(", ");
    super(`This Pop-up can't be deleted while creatives open it: ${names}. Delete them first.`);
    this.name = "PopupLinkedCreativesError";
  }
}
