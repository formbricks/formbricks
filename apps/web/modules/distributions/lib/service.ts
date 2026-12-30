import "server-only";
import { prisma } from "@formbricks/database";
import { isForeignKeyConstraintError, isUniqueConstraintError } from "@formbricks/database/errors";
import type { DistributionStatus, DistributionType, Prisma } from "@formbricks/database/prisma";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import { ZSurveyRecaptcha } from "@formbricks/types/surveys/types";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { DEFAULT_V3_SURVEY_LANGUAGE } from "@/app/api/v3/surveys/schemas";
import { DISTRIBUTIONS_PER_SURVEY_MAX } from "./limits";
import { type TDistributionLinkSettings, updateDistributionLinkSettings } from "./link-settings";
import { writeDistributionShareCard } from "./share-card";
import { type TDistributionAction, planDistributionMove } from "./status";

/**
 * The distributions module behind the v3 Distributions API and its MCP tools: reading, making, changing,
 * moving and deleting a survey's distributions, with the status, delete and Survey link rules (spec "Data
 * model"). Listing is in `list.ts`, the numbers in `stats.ts`.
 *
 * It decides nothing about who may act and writes no audit event: callers authorize first and hand over a
 * survey they resolved, and the entry points write the event.
 */

export const distributionSelect = {
  id: true,
  surveyId: true,
  name: true,
  type: true,
  status: true,
  isSurveyLink: true,
  access: true,
  pin: true,
  isVerifyEmailEnabled: true,
  recaptcha: true,
  finishLater: true,
  metadata: true,
  slug: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DistributionSelect;

/** A distribution as the module hands it out. The API never returns `pin`, only `hasPin`; the editor page hands it to members who can edit. */
export type TDistributionRecord = Prisma.DistributionGetPayload<{ select: typeof distributionSelect }>;

/** What the module needs of a distribution's survey. */
export type TDistributionSurvey = {
  id: string;
  workspaceId: string;
  type: "link" | "app";
  archived: boolean;
  /** The survey's default language code, which keys the default text of a share card on the wire. */
  defaultLanguage: string;
  languageCodes: ReadonlySet<string>;
};

/**
 * The survey distributions belong to, or null when it doesn't exist. Unscoped on purpose: the API resolves
 * the workspace from the survey and authorizes it before anything else, answering one 403 whether the
 * survey is missing or someone else's.
 */
export const getDistributionSurvey = async (surveyId: string): Promise<TDistributionSurvey | null> => {
  const survey = await prisma.survey.findUnique({
    where: { id: surveyId },
    select: {
      id: true,
      workspaceId: true,
      type: true,
      archivedAt: true,
      languages: { select: { default: true, language: { select: { code: true } } } },
    },
  });
  if (!survey) return null;

  const codes = survey.languages.map(({ language }) => language.code);
  const defaultLanguage =
    survey.languages.find((surveyLanguage) => surveyLanguage.default)?.language.code ??
    DEFAULT_V3_SURVEY_LANGUAGE;
  return {
    id: survey.id,
    workspaceId: survey.workspaceId,
    type: survey.type,
    archived: survey.archivedAt !== null,
    defaultLanguage,
    languageCodes: new Set(codes.length > 0 ? codes : [defaultLanguage]),
  };
};

/** One distribution of the survey, or null when it doesn't exist or is another survey's. */
export const getDistribution = (
  surveyId: string,
  distributionId: string
): Promise<TDistributionRecord | null> =>
  prisma.distribution.findFirst({ where: { id: distributionId, surveyId }, select: distributionSelect });

/** The survey's Survey link, or null for a survey that has none (an app survey). */
export const getSurveyLinkDistribution = (surveyId: string): Promise<TDistributionRecord | null> =>
  prisma.distribution.findFirst({ where: { surveyId, isSurveyLink: true }, select: distributionSelect });

// ---------------------------------------------------------------------------------------------------------
// Settings shared by create and update
// ---------------------------------------------------------------------------------------------------------

/** A distribution's settings on the wire, as the create and update bodies carry them. */
export type TDistributionSettingsInput = {
  name?: string;
  access?: "anyone" | "invite_only";
  pin?: string | null;
  isVerifyEmailEnabled?: boolean;
  recaptcha?: { enabled: boolean; threshold: number } | null;
  finishLater?: TFinishLater | null;
  shareCard?: Parameters<typeof writeDistributionShareCard>[0];
  slug?: string | null;
};

export type TDistributionSettingsRefusal =
  | { ok: false; reason: "invalid"; issues: InvalidParam[] }
  | { ok: false; reason: "slug_taken" };

/**
 * Check the settings against the distribution's type and survey, and turn them into the stored columns.
 * Only a Link holds invites, so only a Link can be invite-only (ADR 0116); a pretty URL belongs to one Link
 * (ADR 0114). The share card's old value is needed because a new card keeps the stored keys it doesn't own.
 */
const planSettings = (
  input: TDistributionSettingsInput,
  {
    type,
    survey,
    storedMetadata,
  }: { type: DistributionType; survey: TDistributionSurvey; storedMetadata: unknown }
): { ok: true; settings: TDistributionLinkSettings; name?: string } | TDistributionSettingsRefusal => {
  const issues: InvalidParam[] = [];
  const name = input.name?.trim();
  if (input.name !== undefined && !name) issues.push({ name: "name", reason: "Must not be blank." });
  if (input.access === "invite_only" && type !== "link") {
    issues.push({ name: "access", reason: "Only a link distribution can take answers only from invites." });
  }
  if (input.slug && type !== "link") {
    issues.push({ name: "slug", reason: "Only a link distribution has a pretty URL." });
  }
  if (input.recaptcha && !ZSurveyRecaptcha.safeParse(input.recaptcha).success) {
    issues.push({ name: "recaptcha.threshold", reason: "Must be between 0.1 and 0.9 in steps of 0.1." });
  }

  let metadata: TDistributionLinkSettings["metadata"];
  if (input.shareCard !== undefined) {
    const card = writeDistributionShareCard(input.shareCard, storedMetadata, survey);
    if (card.ok) metadata = card.metadata;
    else issues.push(...card.issues);
  }

  if (issues.length > 0) return { ok: false, reason: "invalid", issues };
  return {
    ok: true,
    name,
    settings: {
      access: input.access,
      pin: input.pin,
      isVerifyEmailEnabled: input.isVerifyEmailEnabled,
      recaptcha: input.recaptcha,
      finishLater: input.finishLater,
      metadata,
      slug: input.slug,
    },
  };
};

/**
 * Whether another survey's own pretty URL holds the slug. A Survey link mirrors its survey's slug, so a
 * clash with a distribution, or with a link survey, also fails on the distributions' unique index; this
 * catches an app survey's slug, which no distribution mirrors.
 */
const isSlugTakenBySurvey = async (
  slug: string,
  ownSurveyId: string | null,
  db: Pick<Prisma.TransactionClient, "survey">
): Promise<boolean> =>
  (await db.survey.count({
    where: { slug, ...(ownSurveyId ? { NOT: { id: ownSurveyId } } : {}) },
  })) > 0;

/**
 * Lock the survey's row, without blocking its responses' inserts. Taken before any lock on its
 * distributions: a survey save locks the survey and its trigger then writes the Survey link, so a write that
 * locked them the other way round could deadlock with it.
 */
const lockSurveyRow = (tx: Prisma.TransactionClient, surveyId: string) =>
  tx.$queryRaw`SELECT "id" FROM "Survey" WHERE "id" = ${surveyId} FOR NO KEY UPDATE`;

// ---------------------------------------------------------------------------------------------------------
// Create and update
// ---------------------------------------------------------------------------------------------------------

export type TCreateDistributionResult =
  | { ok: true; distribution: TDistributionRecord }
  | TDistributionSettingsRefusal
  | { ok: false; reason: "survey_not_link" | "survey_archived" | "limit_exceeded" };

/**
 * Make a draft distribution of a link survey. The Survey link is made with the survey, never here. A survey
 * holds at most `DISTRIBUTIONS_PER_SURVEY_MAX`: counted under a lock on the survey row (one that doesn't
 * block its responses' inserts), so two creates at once can't both take the last place.
 */
export const createDistribution = async ({
  survey,
  type,
  input,
}: {
  survey: TDistributionSurvey;
  type: DistributionType;
  input: TDistributionSettingsInput & { name: string };
}): Promise<TCreateDistributionResult> => {
  // Answered before the settings are checked; decided again below, on the survey as it is under the lock.
  if (survey.type !== "link") return { ok: false, reason: "survey_not_link" };
  if (survey.archived) return { ok: false, reason: "survey_archived" };

  const plan = planSettings(input, { type, survey, storedMetadata: {} });
  if (!plan.ok) return plan;

  try {
    return await prisma.$transaction(async (tx): Promise<TCreateDistributionResult> => {
      await lockSurveyRow(tx, survey.id);
      const stored = await tx.survey.findUnique({
        where: { id: survey.id },
        select: { type: true, archivedAt: true },
      });
      if (stored?.type !== "link") return { ok: false, reason: "survey_not_link" };
      if (stored.archivedAt) return { ok: false, reason: "survey_archived" };
      if ((await tx.distribution.count({ where: { surveyId: survey.id } })) >= DISTRIBUTIONS_PER_SURVEY_MAX) {
        return { ok: false, reason: "limit_exceeded" };
      }
      if (plan.settings.slug && (await isSlugTakenBySurvey(plan.settings.slug, null, tx))) {
        return { ok: false, reason: "slug_taken" };
      }
      const created = await tx.distribution.create({
        data: { name: plan.name ?? input.name, type, surveyId: survey.id, workspaceId: survey.workspaceId },
        select: { id: true },
      });
      await updateDistributionLinkSettings({
        tx,
        distributionId: created.id,
        workspaceId: survey.workspaceId,
        settings: plan.settings,
      });
      const distribution = await tx.distribution.findUniqueOrThrow({
        where: { id: created.id },
        select: distributionSelect,
      });
      return { ok: true, distribution };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return { ok: false, reason: "slug_taken" };
    throw error;
  }
};

export type TUpdateDistributionResult =
  | { ok: true; before: TDistributionRecord; distribution: TDistributionRecord }
  | TDistributionSettingsRefusal
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "stale"; currentUpdatedAt: Date };

/**
 * Rename a distribution or change its settings. The Survey link's settings are also written back to its
 * survey (`updateDistributionLinkSettings`), in the same transaction.
 *
 * The stored distribution is read under a row lock in that transaction, so a new share card is merged
 * into the card as it is when written, and two saves at once apply one after the other. With
 * `expectedUpdatedAt`, a distribution changed since that read is refused (`stale`) and nothing is written.
 */
export const updateDistribution = async ({
  survey,
  distributionId,
  input,
  expectedUpdatedAt,
}: {
  survey: TDistributionSurvey;
  distributionId: string;
  input: TDistributionSettingsInput;
  expectedUpdatedAt?: Date;
}): Promise<TUpdateDistributionResult> => {
  try {
    return await prisma.$transaction(async (tx): Promise<TUpdateDistributionResult> => {
      await lockSurveyRow(tx, survey.id);
      await tx.$queryRaw`
        SELECT "id" FROM "Distribution" WHERE "id" = ${distributionId} AND "surveyId" = ${survey.id} FOR UPDATE`;
      const before = await tx.distribution.findFirst({
        where: { id: distributionId, surveyId: survey.id },
        select: distributionSelect,
      });
      if (!before) return { ok: false, reason: "not_found" };
      if (expectedUpdatedAt && before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        return { ok: false, reason: "stale", currentUpdatedAt: before.updatedAt };
      }

      const plan = planSettings(input, { type: before.type, survey, storedMetadata: before.metadata });
      if (!plan.ok) return plan;
      if (
        plan.settings.slug &&
        plan.settings.slug !== before.slug &&
        (await isSlugTakenBySurvey(plan.settings.slug, before.isSurveyLink ? survey.id : null, tx))
      ) {
        return { ok: false, reason: "slug_taken" };
      }

      if (plan.name !== undefined) {
        await tx.distribution.update({
          where: { id: before.id },
          data: { name: plan.name },
          select: { id: true },
        });
      }
      await updateDistributionLinkSettings({
        tx,
        distributionId: before.id,
        workspaceId: survey.workspaceId,
        settings: plan.settings,
      });
      const distribution = await tx.distribution.findUniqueOrThrow({
        where: { id: before.id },
        select: distributionSelect,
      });
      return { ok: true, before, distribution };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return { ok: false, reason: "slug_taken" };
    throw error;
  }
};

// ---------------------------------------------------------------------------------------------------------
// Status moves
// ---------------------------------------------------------------------------------------------------------

export type TMoveDistributionResult =
  | { ok: true; before: DistributionStatus; distribution: TDistributionRecord; changed: boolean }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "survey_link" }
  | { ok: false; reason: "invalid_state"; status: DistributionStatus };

/**
 * Publish, pause, resume, archive or unarchive a distribution. Read, decided and written under a lock on
 * its row, so of two moves at once the second is decided on the status the first left, and `before` is the
 * status this move really changed.
 */
export const moveDistribution = async ({
  surveyId,
  distributionId,
  action,
}: {
  surveyId: string;
  distributionId: string;
  action: TDistributionAction;
}): Promise<TMoveDistributionResult> =>
  prisma.$transaction(async (tx): Promise<TMoveDistributionResult> => {
    await tx.$queryRaw`
      SELECT "id" FROM "Distribution" WHERE "id" = ${distributionId} AND "surveyId" = ${surveyId} FOR NO KEY UPDATE`;
    const current = await tx.distribution.findFirst({
      where: { id: distributionId, surveyId },
      select: distributionSelect,
    });
    if (!current) return { ok: false, reason: "not_found" };

    const move = planDistributionMove(current, action);
    if (!move.ok) {
      return move.reason === "survey_link"
        ? { ok: false, reason: "survey_link" }
        : { ok: false, reason: "invalid_state", status: current.status };
    }
    if (!move.changed) return { ok: true, before: current.status, distribution: current, changed: false };

    const distribution = await tx.distribution.update({
      where: { id: current.id },
      data: { status: move.to },
      select: distributionSelect,
    });
    return { ok: true, before: current.status, distribution, changed: true };
  });

// ---------------------------------------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------------------------------------

export type TDeleteDistributionResult =
  | { ok: true; deleted: { id: string; type: DistributionType; status: DistributionStatus; invites: number } }
  | { ok: false; reason: "not_found" | "survey_link" | "has_responses" };

/**
 * Delete a distribution without responses, in any status. Its invites go with it (their foreign key
 * cascades) and its displays lose it. The row is locked first, so what is returned for the audit event is
 * what was deleted, and a response being stored waits: its foreign key then finds no distribution.
 */
export const deleteDistribution = async ({
  surveyId,
  distributionId,
}: {
  surveyId: string;
  distributionId: string;
}): Promise<TDeleteDistributionResult> => {
  try {
    return await prisma.$transaction(async (tx): Promise<TDeleteDistributionResult> => {
      await tx.$queryRaw`
        SELECT "id" FROM "Distribution" WHERE "id" = ${distributionId} AND "surveyId" = ${surveyId} FOR UPDATE`;
      const distribution = await tx.distribution.findFirst({
        where: { id: distributionId, surveyId },
        select: { id: true, type: true, status: true, isSurveyLink: true },
      });
      if (!distribution) return { ok: false, reason: "not_found" };
      if (distribution.isSurveyLink) return { ok: false, reason: "survey_link" };

      if ((await tx.response.count({ where: { distributionId: distribution.id } })) > 0) {
        return { ok: false, reason: "has_responses" };
      }
      const invites = await tx.surveyInvite.count({ where: { distributionId: distribution.id } });
      await tx.distribution.delete({ where: { id: distribution.id }, select: { id: true } });
      return {
        ok: true,
        deleted: { id: distribution.id, type: distribution.type, status: distribution.status, invites },
      };
    });
  } catch (error) {
    if (isForeignKeyConstraintError(error)) return { ok: false, reason: "has_responses" };
    throw error;
  }
};
