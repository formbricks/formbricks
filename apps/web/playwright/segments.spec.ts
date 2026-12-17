import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { seedAppSurvey } from "./utils/app-survey";
import { clickUntilVisible } from "./utils/click-until";
import { SDK_SCRIPTS, configuredAppUrl, serveSdkHostPage } from "./utils/sdk-host-page";
import { OPEN_TEXT_PRESET_HEADLINE, emailSegmentFilters } from "./utils/seed";

// Exercises the interaction-based segment filter (ENG-1275): adding the "Survey interaction"
// filter, configuring its scope/window, its empty-survey validation, and persisting the segment.
// Requires the enterprise Contacts entitlement (present in CI, same as the contacts API specs).
test.describe("Interaction-based segments", () => {
  test("creates a segment with a survey interaction filter", async ({ page, users }) => {
    const user = await users.create({ workspaceName: "Interaction Segments" });
    await user.login();

    const segmentTitle = `Interaction segment ${Date.now()}`;

    await page.goto(`/workspaces/${user.workspaceId}/segments`, { waitUntil: "domcontentloaded" });

    // Open the create-segment modal. The page is read before it hydrates, so a single click can be dropped.
    const dialog = page.getByRole("dialog");
    await clickUntilVisible(page.getByRole("button", { name: "Create segment" }).first(), dialog);

    await dialog.getByPlaceholder("Ex. Power users").fill(segmentTitle);

    // Add the survey interaction filter via the Add filter modal.
    await dialog.getByRole("button", { name: "Add filter" }).click();
    await page.getByTestId("filter-btn-survey-interaction").click();

    // The filter row renders pre-filled with the "have seen" interaction.
    const interactionSelect = dialog.getByLabel("Survey interaction");
    await expect(interactionSelect).toBeVisible();
    await expect(interactionSelect).toContainText("have seen");

    // Switch scope to "specific surveys" — this reveals the survey picker and, while empty, an error.
    await dialog.getByLabel("Surveys").click();
    await page.getByRole("option", { name: "specific surveys" }).click();
    await expect(dialog.getByText("Select at least one survey")).toBeVisible();

    // Pick the workspace's seeded survey; the error clears once one is selected.
    await dialog.getByPlaceholder("Select").last().click();
    await page.getByText("E2E Seed Survey").click();
    await expect(dialog.getByText("Select at least one survey")).toBeHidden();

    // Persist the segment and confirm it shows up in the list.
    await dialog.getByRole("button", { name: "Create segment" }).click();
    await expect(page.getByText(segmentTitle)).toBeVisible();
  });
});

test("the web SDK only shows a targeted survey to contacts in its segment", async ({ browser, users }) => {
  const { workspaceId, surveyId, actionKey } = await seedAppSurvey(users);
  const targetEmail = "member@example.com";
  await prisma.survey.update({
    where: { id: surveyId },
    data: { segment: { update: { filters: emailSegmentFilters(targetEmail) } } },
  });

  const triggerAs = async (visitor: Page, hostUrl: string, email: string) => {
    await visitor.goto(`${hostUrl}/?formbricksDebug=true`);
    await visitor.waitForFunction(() => "formbricks" in window);
    const [updated] = await Promise.all([
      visitor.waitForResponse(
        (response) =>
          response.url().endsWith(`/client/${workspaceId}/user`) &&
          response.request().method() === "POST" &&
          response.request().postDataJSON().attributes?.email === email
      ),
      visitor.evaluate(
        async ({ email, actionKey }) => {
          const sdk = (
            window as unknown as {
              formbricks: {
                setUserId(id: string): Promise<void>;
                setAttributes(attributes: Record<string, string>): Promise<void>;
                track(key: string): Promise<void>;
              };
            }
          ).formbricks;
          await sdk.setUserId(`visitor-${email}`);
          await sdk.setAttributes({ email });
          await sdk.track(actionKey);
        },
        { email, actionKey }
      ),
    ]);
    expect(updated.ok()).toBe(true);
  };

  for (const script of SDK_SCRIPTS) {
    await test.step(`${script.name} displays the survey only to the matching contact`, async () => {
      const host = await serveSdkHostPage({
        appUrl: configuredAppUrl(),
        getWorkspaceId: () => workspaceId,
        scriptPath: script.path,
      });
      // Each visitor starts with an empty identity and display history, including between scripts.
      const [member, other] = await Promise.all([browser.newPage(), browser.newPage()]);
      try {
        // Old JS Core already has the full survey. The web shell fetches it on the trigger.
        const [survey] = await Promise.all([
          script.name === "web shell"
            ? member.waitForResponse((response) =>
                new URL(response.url()).pathname.endsWith(`/client/${workspaceId}/surveys/${surveyId}`)
              )
            : undefined,
          triggerAs(member, host.url, targetEmail),
          triggerAs(other, host.url, "outside@example.com"),
        ]);
        if (survey) expect(survey.ok()).toBe(true);
        await expect(member.getByRole("dialog").getByText(OPEN_TEXT_PRESET_HEADLINE)).toBeVisible();
        await expect(other.getByText("Not shown: this visitor is not in the survey's segment")).toBeVisible();
        await expect(other.locator("#formbricks-modal-container")).toHaveCount(0);
      } finally {
        await Promise.all([member.close(), other.close(), host.close()]);
      }
    });
  }
});
