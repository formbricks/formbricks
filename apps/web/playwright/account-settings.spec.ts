import { expect } from "@playwright/test";
import { randomInt } from "node:crypto";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { clickUntilURL } from "./utils/click-until";
import { waitForEmailLink } from "./utils/mailbox";
import { seedPublishedSurvey } from "./utils/seed";

/**
 * The personal account settings end to end: the way back to the workspace, email alerts, the profile, and an
 * email change. One journey with `test.step` phases — the email change signs the user out, so it goes last.
 *
 * Asserted at feature level — what the page shows and what the database holds — never how the page talks to
 * the server, so the same spec holds before and after these pages moved from server actions onto
 * `/api/internal/users/me` (ENG-3984). The password reset journey is password-reset.spec.ts; SSO account deletion
 * needs an identity provider the E2E stack does not have, so its routes are covered by route tests instead.
 */

const stamp = () => `${Date.now()}-${randomInt(1e6)}`;

const storedUser = (id: string) =>
  prisma.user.findUniqueOrThrow({
    where: { id },
    select: { name: true, email: true, notificationSettings: true },
  });

test.describe("Account settings", () => {
  test("returns to the workspace, changes email alerts, the profile name and the email address", async ({
    page,
    users,
  }) => {
    const run = stamp();
    // The fixture's password is the name, and the password field wants an uppercase letter and a digit.
    const name = `Account-${run}`;
    const user = await users.create({
      email: `account-${run}@example.com`,
      name,
      workspaceName: `Account Workspace ${run}`,
    });
    const { workspaceId, organizationId } = user;
    if (!workspaceId || !organizationId) throw new Error("Workspace not seeded for the test user");

    const surveyName = "N".repeat(2000);
    const survey = await seedPublishedSurvey({ workspaceId, userId: user.id, name: surveyName });

    await user.login();

    // ENG-1700: the settings sidebar's back arrow router.push-es the workspace the settings shell resolved.
    // Visiting a second workspace first points the proxy's formbricks-workspace-id cookie at it, while the
    // no-cookie fallback is the first-created workspace, so landing back on the second one proves the cookie
    // wins.
    await test.step("the back arrow returns to the workspace you came from", async () => {
      const secondWorkspace = await prisma.workspace.create({
        data: { name: `Account Second Workspace ${run}`, organizationId },
        select: { id: true },
      });
      await waitForAuthzedOutbox([secondWorkspace.id]);
      const secondSurveys = new RegExp(`/workspaces/${secondWorkspace.id}/surveys`);

      await page.goto(`/workspaces/${secondWorkspace.id}/surveys`, { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(secondSurveys);
      await page.goto("/account/settings/profile", { waitUntil: "domcontentloaded" });

      // Retried: a click that lands before the page hydrates is dropped and the page stays put.
      await clickUntilURL(
        page.getByRole("complementary").getByRole("button", { name: "Back", exact: true }),
        secondSurveys
      );
    });

    const alertSwitch = () => page.getByRole("row").filter({ hasText: surveyName }).getByRole("switch");
    const autoSubscribeSwitch = () =>
      page.getByRole("switch", { name: "toggle notification settings for unsubscribedOrganizationIds" });

    await test.step("turn on the response alert for a survey", async () => {
      // `load`, not `domcontentloaded`: a click on the server-rendered switch before hydration does nothing.
      await page.goto("/account/settings/notifications", { waitUntil: "load" });
      await expect(alertSwitch()).not.toBeChecked();

      // Check before clicking: Playwright would scroll an off-screen switch into view.
      for (const toggle of await page.getByRole("switch").all()) {
        await expect(toggle).toBeInViewport({ ratio: 1 });
      }

      await alertSwitch().click();
      await expect(page.getByText("Notification settings updated")).toBeVisible();
      await expect(alertSwitch()).toBeChecked();

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(alertSwitch()).toBeChecked();
      const { notificationSettings } = await storedUser(user.id);
      expect(notificationSettings).toMatchObject({ alert: { [survey.id]: true } });
    });

    await test.step("stop auto-subscribing to the organization's new surveys", async () => {
      await expect(autoSubscribeSwitch()).toBeChecked();

      await autoSubscribeSwitch().click();
      await expect(autoSubscribeSwitch()).not.toBeChecked();

      // Flipping a second switch keeps the first: each change is applied to what is stored.
      await expect
        .poll(async () => (await storedUser(user.id)).notificationSettings)
        .toMatchObject({ alert: { [survey.id]: true }, unsubscribedOrganizationIds: [organizationId] });
    });

    await test.step("confirm both email opt-outs on a phone, including a repeat visit", async () => {
      await autoSubscribeSwitch().click();
      await expect(autoSubscribeSwitch()).toBeChecked();

      const desktop = page.viewportSize();
      await page.setViewportSize({ width: 375, height: 812 });
      const settings = "/account/settings/notifications";
      const settingsLink = page.getByRole("link", { name: "Account settings" });
      const checkOptOut = async (url: string, message: RegExp, confirm = false) => {
        await page.goto(url);
        const action = page.getByRole("button", { name: /Turn off notifications/ });
        if (confirm) {
          await expect(action).toBeInViewport({ ratio: 1 });
          await action.click();
        }
        await expect(page.getByRole("status").filter({ hasText: message })).toBeInViewport({ ratio: 1 });
        await expect(page.getByText("Oops, tiny screen detected!")).toBeHidden();
        await expect(settingsLink).toBeHidden();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
      };

      const organizationLink = `${settings}?type=unsubscribedOrganizationIds&elementId=${organizationId}`;
      const surveyLink = `${settings}?type=alert&elementId=${survey.id}`;
      await checkOptOut(`${settings}?type=unknown&elementId=${survey.id}`, /link is not valid/);
      await checkOptOut(organizationLink, /not be auto-subscribed/, true);
      expect((await storedUser(user.id)).notificationSettings).toMatchObject({
        alert: { [survey.id]: true },
        unsubscribedOrganizationIds: [organizationId],
      });
      await checkOptOut(surveyLink, /not receive any more emails/, true);
      await checkOptOut(organizationLink, /not be auto-subscribed/);
      await checkOptOut(surveyLink, /not receive any more emails/);
      expect((await storedUser(user.id)).notificationSettings).toMatchObject({
        alert: { [survey.id]: false },
        unsubscribedOrganizationIds: [organizationId],
      });

      if (desktop) await page.setViewportSize(desktop);
      await expect(settingsLink).toHaveAttribute("href", settings);
      await settingsLink.click();
      await expect(alertSwitch()).not.toBeChecked();
      await expect(autoSubscribeSwitch()).not.toBeChecked();
    });

    await test.step("rename yourself", async () => {
      // `load`: a value filled before hydration is reset by it, leaving the form clean and Save disabled.
      await page.goto("/account/settings/profile", { waitUntil: "load" });
      const nameInput = page.getByRole("textbox", { name: "Full name" });
      await expect(nameInput).toHaveValue(name);

      await nameInput.fill(`Renamed ${run}`);
      // The form reloads the page once the name is saved; wait for that before the next step fills it in.
      const reloaded = page.waitForEvent("load");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await reloaded;

      await expect(page.getByRole("textbox", { name: "Full name" })).toHaveValue(`Renamed ${run}`);
      await expect.poll(async () => (await storedUser(user.id)).name).toBe(`Renamed ${run}`);
    });

    await test.step("change the email address, confirmed with the password", async () => {
      const newEmail = `account-changed-${run}@example.com`;
      await page.getByRole("textbox", { name: "Email" }).fill(newEmail);
      await page.getByRole("button", { name: "Save", exact: true }).click();

      // The fixture's password is the user's original name.
      await page.getByPlaceholder("*******").fill(name);
      // With verification on, the form reloads the page once the link is sent; let it finish before leaving.
      const reloaded = page.waitForEvent("load");
      await page.getByRole("button", { name: "Change email" }).click();
      await reloaded;

      // Email verification is on in the E2E stack: a link goes to the new address, and nothing changes until it
      // is opened. The toast is gone with the reload, so the email is the signal.
      const verifyLink = await waitForEmailLink(newEmail, /verify-email-change/);
      expect((await storedUser(user.id)).email).toBe(`account-${run}@example.com`);

      // Opening it changes the address and signs the user out.
      await page.goto(verifyLink);
      await expect(page.getByText("Email changed successfully")).toBeVisible();
      await expect.poll(async () => (await storedUser(user.id)).email).toBe(newEmail);
    });
  });
});
