import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { hasPrismaErrorCode } from "@/lib/utils/prisma-error";
import { type TSurveyInviteEmbeddedValue, planSurveyInviteEmbeddedData } from "./embedded-data";
import {
  type TSurveyInviteRecord,
  type TSurveyInviteSurvey,
  expiryProblem,
  getSurveyInvite,
  surveyInviteSelect,
} from "./service";
import { type TSurveyInviteStatus, getSurveyInviteStatus } from "./status";

/**
 * Changing, revoking and deleting an invite (spec 5.2): what each allows in the invite's state (ADR 0092),
 * checked by the write itself or under the invite's row lock.
 */

/** What can't change in the invite's current state (ADR 0092). */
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
  try {
    // The condition is the delete's own `WHERE`, and the row comes back from the delete itself.
    const invite = await prisma.surveyInvite.delete({
      where: { id: inviteId, surveyId, startedAt: null, completedAt: null, response: { is: null } },
      select: surveyInviteSelect,
    });
    return { ok: true, invite };
  } catch (error) {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      !hasPrismaErrorCode(error, PrismaErrorType.RecordNotFound)
    ) {
      throw error;
    }
  }

  // Nothing deleted: the invite is missing, or its state keeps it. Only a refusal reads it.
  const current = await getSurveyInvite(surveyId, inviteId);
  if (!current) return { ok: false, reason: "not_found" };
  return { ok: false, reason: "invalid_state", status: getSurveyInviteStatus(current, now), field: "delete" };
};
