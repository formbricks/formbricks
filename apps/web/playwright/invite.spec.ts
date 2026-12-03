import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import type { UserFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import { JOURNEY_PASSWORD, VERIFICATION_REQUESTED_URL, submitSignupForm } from "./utils/auth-forms";
import { waitForEmailLink } from "./utils/mailbox";

/**
 * Invites the address through the real UI as the signed-in `inviter`, with the dialog's default role, and
 * returns the link the inviter would share.
 */
const inviteAndCopyLink = async (
  page: Page,
  inviter: UserFixture,
  { name, email }: { name: string; email: string }
): Promise<string> => {
  // Navigate by the fixture's known workspace id rather than waiting on the post-login landing page, which
  // differs depending on whether the workspace has any surveys.
  await page.goto(`/workspaces/${inviter.workspaceId}/settings/organization/teams`);
  await page.waitForURL(/\/organizations\/[^/]+\/settings\/teams/);
  await page.locator('[data-testid="members-loading-card"]:first-child').waitFor({ state: "hidden" });

  await page.getByRole("button", { name: "Invite member" }).click();
  // In the dialog: the page's Member attributes list has a "Copy email" badge too.
  const inviteDialog = page.getByRole("dialog");
  await inviteDialog.getByLabel("Full Name").fill(name);
  await inviteDialog.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(page.locator(".formbricks__toast__success")).toBeVisible({ timeout: 15000 });

  const invitedMemberInfo = page.getByTestId("members-table").getByRole("row").filter({ hasText: email });
  await expect(invitedMemberInfo).toBeVisible({ timeout: 10000 });
  await invitedMemberInfo.getByTestId("member-row-menu").click();
  await page.getByRole("menuitem", { name: "Share invite link" }).click();
  const inviteLink = await (await page.waitForSelector("#inviteLinkText")).inputValue();
  expect(inviteLink).toBeTruthy();
  return inviteLink;
};

test.describe("Invite acceptance", () => {
  test("a new person signs up from the invite link and joins with the invited role", async ({
    page,
    users,
    browser,
  }) => {
    const inviteeEmail = `invitee-new-${test.info().workerIndex}-${Date.now()}@example.com`;
    const inviter = await users.create({ skipSurveySeed: true });
    await inviter.login();

    const inviteLink = await test.step("invite the address and copy the link", () =>
      inviteAndCopyLink(page, inviter, { name: "New Invitee", email: inviteeEmail }));
    const { role: invitedRole } = await prisma.invite.findFirstOrThrow({
      where: { email: inviteeEmail, organizationId: inviter.organizationId },
      select: { role: true },
    });

    // A separate context so the invitee is anonymous.
    const inviteeContext = await browser.newContext();
    const inviteePage = await inviteeContext.newPage();
    try {
      await test.step("sign up from the invite link", async () => {
        await inviteePage.goto(inviteLink);
        await inviteePage.getByRole("link", { name: "Create an account" }).click();
        await inviteePage.waitForURL(/\/auth\/signup\?inviteToken=/);
        await submitSignupForm(inviteePage, {
          name: "New Invitee",
          email: inviteeEmail,
          password: JOURNEY_PASSWORD,
        });
        await inviteePage.waitForURL(VERIFICATION_REQUESTED_URL);
      });

      await test.step("verify the address and land in the inviting organization", async () => {
        // Opened in the browser that signed up, so it signs the invitee in (ENG-1746).
        await inviteePage.goto(await waitForEmailLink(inviteeEmail, /verify-email/));
        await expect(inviteePage).not.toHaveURL(/\/auth\//, { timeout: 30_000 });
        await expect(inviteePage).toHaveURL(new RegExp(`${inviter.organizationId}|${inviter.workspaceId}`), {
          timeout: 30_000,
        });
      });
    } finally {
      await inviteeContext.close();
    }

    // Joined the inviting organization only, with the role the invite carried, and the invite is spent.
    const invitee = await prisma.user.findUniqueOrThrow({
      where: { email: inviteeEmail },
      select: { memberships: { select: { organizationId: true, role: true } } },
    });
    expect(invitee.memberships).toEqual([{ organizationId: inviter.organizationId, role: invitedRole }]);
    expect(await prisma.invite.count({ where: { email: inviteeEmail } })).toBe(0);
  });

  /**
   * ENG-2091: an invitee who already has a Formbricks account used to be sent to "please confirm your
   * email address" for a verification email that is never sent, in front of a resend button that no-ops
   * for an already-verified address — and their invite was consumed on the way, so logging in afterwards
   * showed "Invite Not Found".
   *
   * The invite must now survive and the screen must offer a way out. Deliberately the same screen a new
   * address gets: routing this case elsewhere would make the response an account-existence lookup
   * (ENG-2099).
   */
  test("an address that already has an account is routed to login with the invite intact @slow", async ({
    page,
    users,
    browser,
  }) => {
    // The invitee already has a Formbricks account with this address — the precondition for the bug.
    const inviteeEmail = `invitee-existing-${Date.now()}@corporate-example.com`;
    const invitee = await users.create({ email: inviteeEmail, skipSurveySeed: true });

    const inviter = await users.create({ skipSurveySeed: true });
    await inviter.login();

    const inviteLink = await test.step("invite the existing user and copy the link", () =>
      inviteAndCopyLink(page, inviter, { name: "Existing Person", email: inviteeEmail }));

    // A separate context so the invitee is anonymous — the inviter's session would otherwise trip the
    // "email does not match" branch on /invite.
    const inviteeContext = await browser.newContext();
    const inviteePage = await inviteeContext.newPage();
    try {
      await inviteePage.goto(inviteLink);
      await inviteePage.getByRole("link", { name: "Create an account" }).click();
      await inviteePage.waitForURL(/\/auth\/signup\?inviteToken=/);
      await submitSignupForm(inviteePage, {
        name: "Existing Person",
        email: inviteeEmail,
        password: "SomeOtherPassword1!",
      });

      // Lands on the SAME screen a brand-new address gets, so the response can't be used to tell whether
      // the account exists (ENG-2099). Which screen that is depends only on EMAIL_VERIFICATION_DISABLED
      // (the E2E stack runs with verification on), never on the address.
      await inviteePage.waitForURL(VERIFICATION_REQUESTED_URL);

      // There must be a way out, because for this visitor no email is coming and the resend button no-ops
      // on an already-verified address. That link is the whole point of the fix: before it, the screen was
      // a dead end and the invite had already been consumed. The verification-disabled screen carries the
      // same callback; `verification-links.test.ts` covers it.
      const loginLink = inviteePage.getByRole("link", { name: "Log in" });
      await expect(loginLink).toBeVisible();
      await expect(loginLink).toHaveAttribute("href", /callbackUrl=.*invite/);
    } finally {
      await inviteeContext.close();
    }

    // The invite must survive so logging in can still accept it, and nothing may have joined the existing
    // account to the org behind the user's back.
    expect(await prisma.invite.count({ where: { email: inviteeEmail } })).toBe(1);
    expect(
      await prisma.membership.count({
        where: { userId: invitee.id, organizationId: inviter.organizationId },
      })
    ).toBe(0);
  });
});
