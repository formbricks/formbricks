import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { resetDb } from "@/integration/reset-db";
import { seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { updateSurvey, updateSurveyDraft } from "@/modules/survey/editor/lib/survey";
import { updateDistributionLinkSettings } from "./link-settings";

/**
 * ENG-8354 against the real `distribution_survey_link` trigger, which copies a survey's link columns onto
 * its Survey link on every save. An editor tab opened before the Survey link's settings changed in the Link
 * editor still holds the old values; saving it must not put them back.
 */

beforeEach(async () => {
  await resetDb();
});

const loadSurvey = async (surveyId: string): Promise<TSurvey> =>
  prisma.survey
    .findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
    .then((survey) => transformPrismaSurvey<TSurvey>(survey));

describe("saving a link survey from a stale editor", () => {
  test("keeps the Survey link's settings made since the editor loaded", async () => {
    const { surveyId, workspaceId } = await seedInviteSurvey();
    const staleEditorSurvey = await loadSurvey(surveyId);
    const surveyLink = await prisma.distribution.findFirstOrThrow({
      where: { surveyId, isSurveyLink: true },
    });

    await prisma.$transaction((tx) =>
      updateDistributionLinkSettings({
        tx,
        distributionId: surveyLink.id,
        workspaceId,
        settings: { pin: "4321", isVerifyEmailEnabled: true, slug: "tell-us", access: "invite_only" },
      })
    );

    await updateSurvey({ ...staleEditorSurvey, name: "Renamed" }, { keepsSurveyLinkSettings: true });

    expect(
      await prisma.distribution.findUniqueOrThrow({
        where: { id: surveyLink.id },
        select: { pin: true, isVerifyEmailEnabled: true, slug: true, access: true },
      })
    ).toEqual({ pin: "4321", isVerifyEmailEnabled: true, slug: "tell-us", access: "invite_only" });
    expect((await loadSurvey(surveyId)).name).toBe("Renamed");
  });

  // A live survey's save is refused when anything changed since it was read; a draft's autosave isn't.
  test("a draft's save keeps settings saved between its read of the survey and its write", async () => {
    const { surveyId, workspaceId } = await seedInviteSurvey({ status: "draft" });
    const editorSurvey = await loadSurvey(surveyId);
    const surveyLink = await prisma.distribution.findFirstOrThrow({
      where: { surveyId, isSurveyLink: true },
    });

    // The save opens its transaction once it has read the survey: that is where the Link save slips in.
    const transaction = prisma.$transaction.bind(prisma);
    const spy = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: unknown[]) => {
      await transaction((tx) =>
        updateDistributionLinkSettings({
          tx,
          distributionId: surveyLink.id,
          workspaceId,
          settings: { pin: "4321" },
        })
      );
      return (transaction as (...a: unknown[]) => Promise<unknown>)(...args);
    });
    await updateSurveyDraft({ ...editorSurvey, name: "Renamed" }, { keepsSurveyLinkSettings: true });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();

    expect(await loadSurvey(surveyId)).toMatchObject({ name: "Renamed", pin: "4321" });
    expect(await prisma.distribution.findUniqueOrThrow({ where: { id: surveyLink.id } })).toMatchObject({
      pin: "4321",
    });
  });
});
