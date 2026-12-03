import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { clickUntil } from "./utils/click-until";
import { openSurveyEditor, uploadImageChoicesForPictureSelection } from "./utils/helper";
import { i18nValue } from "./utils/kitchen-sink";
import { type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

const firstPictureChoiceAltPrefix = "playwright-choice-1--fid--";
const secondPictureChoiceAltPrefix = "playwright-choice-2--fid--";
const PICTURE_QUESTION = "Storage smoke picture choice";

test.describe("Storage Smoke @storage-smoke", () => {
  test("uploads picture selection images against real storage", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    // A draft with one picture selection question and no images yet: the upload is the subject.
    const questions = [
      {
        id: createId(),
        type: "pictureSelection",
        headline: i18nValue(PICTURE_QUESTION),
        required: true,
        allowMulti: false,
        choices: [],
      },
    ] as unknown as TLegacyQuestions;
    const survey = await seedPublishedSurvey({
      workspaceId: user.workspaceId,
      userId: user.id,
      status: "draft",
      elements: questions,
    });

    await user.login();
    await openSurveyEditor(page, user.workspaceId, survey.id);
    // The only question may already be open, and a second click would collapse it: click its card only
    // until its upload input is there.
    const fileInput = page.getByRole("main").locator('input[type="file"]');
    await clickUntil(
      page.getByRole("main").getByText(PICTURE_QUESTION).first(),
      async () => (await fileInput.count()) > 0,
      () => expect(fileInput).toHaveCount(1, { timeout: 5000 })
    );

    await uploadImageChoicesForPictureSelection(page);

    await expect(page.locator(`img[alt^="${firstPictureChoiceAltPrefix}"]`)).toHaveCount(1);
    await expect(page.locator(`img[alt^="${secondPictureChoiceAltPrefix}"]`)).toHaveCount(1);
  });
});
