import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import type { OrganizationRole } from "@formbricks/database/prisma";
import type { UserFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import {
  JOURNEY_PASSWORD,
  VERIFICATION_REQUESTED_URL,
  submitSignupForm,
  uniqueEmail,
} from "./utils/auth-forms";
import { waitForEmailLink } from "./utils/mailbox";

/**
 * Seeds a pending invite from `inviter` and returns the link the inviter would share, minted by the same
 * internal endpoint the members table's "Share invite link" calls. The inviter's UI is not the subject here,
 * so it is seeded rather than clicked.
 */
const seedInviteLink = async (
  page: Page,
  inviter: UserFixture,
  { name, email, role = "member" }: { name: string; email: string; role?: OrganizationRole }
): Promise<string> => {
  const invite = await prisma.invite.create({
    data: {
      name,
      email,
      role,
      organizationId: inviter.organizationId,
      creatorId: inviter.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
    select: { id: true },
  });
  const baseURL = test.info().project.use.baseURL ?? "";
  const response = await page.request.post(`/api/internal/invites/${invite.id}/share-links`, {
    headers: { Origin: new URL(baseURL).origin },
  });
  expect(response.status()).toBe(201);
  const { data } = (await response.json()) as { data: { inviteToken: string } };
  return `${new URL(baseURL).origin}/invite?token=${data.inviteToken}`;
};

test.describe("Invite acceptance", () => {
  test("a new person signs up from the invite link and joins with the invited role", async ({
    page,
    users,
    browser,
  }) => {
    const inviteeEmail = uniqueEmail("invitee-new");
    const inviter = await users.create({ skipSurveySeed: true });
    await inviter.login();

    // Manager: neither the invite's default (member) nor what creating an organization gives (owner), so
    // only a role carried over from the invite can produce it.
    const inviteLink = await seedInviteLink(page, inviter, {
      name: "New Invitee",
      email: inviteeEmail,
      role: "manager",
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

    // Joined the inviting organization only, as the manager it was invited as, and the invite is spent.
    const invitee = await prisma.user.findUniqueOrThrow({
      where: { email: inviteeEmail },
      select: { memberships: { select: { organizationId: true, role: true } } },
    });
    expect(invitee.memberships).toEqual([{ organizationId: inviter.organizationId, role: "manager" }]);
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

    const inviteLink = await seedInviteLink(page, inviter, { name: "Existing Person", email: inviteeEmail });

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
