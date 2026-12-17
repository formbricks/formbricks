import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { uploadImageChoicesForPictureSelection } from "./utils/helper";
import { i18nValue } from "./utils/kitchen-sink";
import { type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

const firstPictureChoiceAltPrefix = "playwright-choice-1--fid--";
const secondPictureChoiceAltPrefix = "playwright-choice-2--fid--";

/** A survey whose only element is a picture selection with no images yet, so the editor offers the upload. */
const pictureSelectionWithoutChoices = (): TLegacyQuestions =>
  [
    {
      id: createId(),
      type: "pictureSelection",
      headline: i18nValue("Storage smoke picture choice"),
      subheader: i18nValue("Storage smoke description"),
      required: true,
      allowMulti: false,
      choices: [],
    },
  ] as unknown as TLegacyQuestions;

test.describe("Storage Smoke @storage-smoke", () => {
  test("uploads picture selection images against real storage", async ({ page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("users.create() did not return a workspaceId");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      status: "draft",
      elements: pictureSelectionWithoutChoices(),
    });
    await user.login();
    await openSeededSurveyInEditor(page, { workspaceId, surveyId });

    await uploadImageChoicesForPictureSelection(page);

    await expect(page.locator(`img[alt^="${firstPictureChoiceAltPrefix}"]`)).toHaveCount(1);
    await expect(page.locator(`img[alt^="${secondPictureChoiceAltPrefix}"]`)).toHaveCount(1);
  });
});
