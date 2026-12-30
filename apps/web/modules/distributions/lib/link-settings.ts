import "server-only";
import { isPrismaKnownRequestError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import type { TSurveyMetadata, TSurveyRecaptcha, TSurveySingleUse } from "@formbricks/types/surveys/types";

/** A Link's own settings (ADR 0116): who may answer, PIN, email verification, reCAPTCHA, Finish later, share card, pretty URL. */
export type TDistributionLinkSettings = Partial<{
  access: "anyone" | "invite_only";
  pin: string | null;
  isVerifyEmailEnabled: boolean;
  recaptcha: TSurveyRecaptcha;
  finishLater: TFinishLater | null;
  metadata: TSurveyMetadata;
  slug: string | null;
}>;

const toJsonColumn = (value: TSurveyRecaptcha | TFinishLater | undefined) =>
  value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue | undefined);

/**
 * Saves a Link's settings, and for the Survey link writes them back to the survey's old columns too, in
 * the caller's transaction. The write-back lasts one minor release, so the previous release's pods during
 * a rolling upgrade, and a rollback, still see them; the next minor release stops it, and 7.0 drops the
 * columns. Only the keys in `settings` change. "Only people with an invite" becomes `singleUse.enabled`,
 * keeping the rest of that JSON (its encryption and "already answered" text stay on the survey). Finish
 * later is the Link's alone and isn't written back.
 *
 * The `distribution_survey_link` trigger then copies the survey's columns onto the Survey link again, which
 * changes nothing: they hold the same values.
 */
export const updateDistributionLinkSettings = async ({
  tx,
  distributionId,
  workspaceId,
  settings,
}: {
  tx: Prisma.TransactionClient;
  distributionId: string;
  workspaceId: string;
  settings: TDistributionLinkSettings;
}): Promise<void> => {
  const { access, pin, isVerifyEmailEnabled, recaptcha, finishLater, metadata, slug } = settings;
  const distribution = await tx.distribution
    .update({
      where: { id: distributionId, workspaceId },
      data: {
        access,
        pin,
        isVerifyEmailEnabled,
        recaptcha: toJsonColumn(recaptcha),
        finishLater: toJsonColumn(finishLater),
        metadata: metadata as Prisma.InputJsonValue | undefined,
        slug,
      },
      select: { surveyId: true, isSurveyLink: true },
    })
    .catch((error: unknown) => {
      if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
        throw new ResourceNotFoundError("Distribution", distributionId);
      }
      throw error;
    });
  if (!distribution.isSurveyLink) return;

  let singleUse: Prisma.InputJsonValue | undefined;
  if (access) {
    const survey: { singleUse: TSurveySingleUse } = await tx.survey.findUniqueOrThrow({
      where: { id: distribution.surveyId },
      select: { singleUse: true },
    });
    singleUse = { isEncrypted: true, ...survey.singleUse, enabled: access === "invite_only" };
  }

  await tx.survey.update({
    where: { id: distribution.surveyId },
    data: {
      pin,
      isVerifyEmailEnabled,
      recaptcha: toJsonColumn(recaptcha),
      metadata: metadata as Prisma.InputJsonValue | undefined,
      slug,
      singleUse,
    },
  });
};
