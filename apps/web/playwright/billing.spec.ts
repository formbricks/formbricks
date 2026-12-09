import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import Stripe from "stripe";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import type {
  TOrganizationBillingPlanLimits,
  TOrganizationStripeBilling,
} from "@formbricks/types/organizations";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { requireLicensedFeature } from "./utils/helper";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import {
  OPEN_TEXT_PRESET_HEADLINE,
  SEEDED_ENDING_HEADLINE,
  seedPublishedSurvey,
  seedResponse,
} from "./utils/seed";

/**
 * Billing on Formbricks Cloud (ENG-7526). Runs only in the `chromium-cloud` project, against a server
 * started with IS_FORMBRICKS_CLOUD=1: on a self-hosted server the billing page is a 404 and paywalls read
 * the licence, not the plan.
 *
 * Plan state is seeded on `OrganizationBilling` through Prisma, never driven through Stripe: a fresh
 * `stripe.lastSyncedAt` keeps the read-through sync from replacing it with what Stripe knows, and each
 * test builds new organizations, so nothing is cached for them yet. Stripe is called for two things only:
 * the price catalog the billing page renders, and the Checkout Session the upgrade starts. The sandbox
 * is the one staging uses, so the upgrade stops at the hand-off to Checkout and never completes a
 * payment: a completed checkout for an organization staging doesn't know makes staging's webhook fail.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;

/** The billing page renders the Stripe catalog, so without a sandbox key it cannot render at all. */
const requireStripeSandbox = (): Stripe => {
  if (stripe) return stripe;
  const message = "STRIPE_SECRET_KEY is not set: the billing page needs the Stripe sandbox catalog.";
  if (process.env.CI)
    throw new Error(`${message} CI must pass the sandbox key to the Cloud server and tests.`);
  test.skip(true, message);
  throw new Error(message);
};

const defaultLimits: TOrganizationBillingPlanLimits = {
  workspaces: 3,
  monthly: { responses: 2000, workflowRuns: null },
};

/** Pro of the catalog on sale (Q4_26); Scale and a Pro without a catalog are legacy plans (ENG-7848). */
const paidStripeState = (
  plan: "pro" | "scale",
  extra: Partial<TOrganizationStripeBilling> = {}
): TOrganizationStripeBilling => ({
  plan,
  ...(plan === "pro" ? { catalog: "Q4_26" as const } : {}),
  interval: "monthly",
  subscriptionStatus: "active",
  subscriptionId: `sub_e2e_${createId()}`,
  hasPaymentMethod: true,
  features: ["dashboards", "bulk-invite", "follow-ups", "custom-links-in-surveys", "custom-redirect-url"],
  lastSyncedAt: new Date().toISOString(),
  ...extra,
});

const hobbyStripeState = (): TOrganizationStripeBilling => ({
  plan: "hobby",
  features: [],
  lastSyncedAt: new Date().toISOString(),
});

const trialStripeState = (daysLeft: number, plan: "pro" | "scale" = "pro"): TOrganizationStripeBilling =>
  paidStripeState(plan, {
    subscriptionStatus: "trialing",
    hasPaymentMethod: false,
    trialStart: new Date(Date.now() - DAY_MS).toISOString(),
    // A minute short of whole days, so the page's ceil() shows exactly `daysLeft` however long the test runs.
    trialEnd: new Date(Date.now() + daysLeft * DAY_MS - 60_000).toISOString(),
  });

/**
 * An organization the user owns, with one workspace and the given billing row. Created before the user
 * signs in, so `login` waits for its memberships to reach SpiceDB.
 */
const createCloudOrganization = async ({
  userId,
  name,
  stripeCustomerId = `cus_e2e_${createId()}`,
  stripeState,
  limits = defaultLimits,
}: {
  userId: string;
  name: string;
  stripeCustomerId?: string;
  stripeState: TOrganizationStripeBilling;
  limits?: TOrganizationBillingPlanLimits;
}): Promise<{ organizationId: string; workspaceId: string }> => {
  const organization = await prisma.organization.create({
    data: {
      name,
      billing: {
        create: {
          stripeCustomerId,
          limits: limits as unknown as Prisma.InputJsonValue,
          stripe: stripeState as unknown as Prisma.InputJsonValue,
          // A day back, so responses seeded now fall inside the current usage cycle.
          usageCycleAnchor: new Date(Date.now() - DAY_MS),
        },
      },
      memberships: { create: { userId, role: "owner", accepted: true } },
      workspaces: { create: { name: `${name} workspace` } },
    },
    select: { id: true, workspaces: { select: { id: true } } },
  });
  return { organizationId: organization.id, workspaceId: organization.workspaces[0].id };
};

const billingPath = (organizationId: string) => `/organizations/${organizationId}/settings/billing`;

/** A plan card on the billing page: the innermost element holding both its heading and its button. */
const planCard = (page: Page, plan: string) =>
  page
    .locator("div")
    .filter({ has: page.getByRole("heading", { level: 3, name: plan, exact: true }) })
    .filter({ has: page.getByRole("button") })
    .last();

test.describe("Billing on Formbricks Cloud", () => {
  test("a Hobby organization meets the paywall, sees the Pro trial, and buying Pro hands off to Stripe Checkout", async ({
    page,
    users,
  }) => {
    const stripeClient = requireStripeSandbox();
    const user = await users.create({ withoutWorkspace: true });

    // Checkout needs a customer Stripe knows; the metadata lets a sweep find what a crashed run left.
    const customer = await stripeClient.customers.create({
      name: "E2E billing",
      metadata: { e2e: "billing.spec.ts", e2eRun: process.env.GITHUB_RUN_ID ?? "local" },
    });
    let checkoutSessionId: string | null = null;
    let successUrl: string | null = null;

    try {
      const { organizationId, workspaceId } = await createCloudOrganization({
        userId: user.id,
        name: "Hobby org",
        stripeCustomerId: customer.id,
        stripeState: hobbyStripeState(),
      });
      await user.login();

      // ADR 0072: a module not for sale online is Hidden. It leaves the navigation and its addresses are
      // not found, never an upgrade prompt.
      await test.step("Analyze and Act are Hidden: not in the navigation, their addresses not found", async () => {
        await page.goto(`/workspaces/${workspaceId}/surveys`);
        await expect(page.getByRole("link", { name: "Surveys" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Feedback Data" })).toHaveCount(0);
        await expect(page.getByRole("link", { name: "Workflows" })).toHaveCount(0);

        for (const path of ["dashboards", "charts", "unify/sources", "workflows"]) {
          await page.goto(`/workspaces/${workspaceId}/${path}`);
          await expect(page.getByRole("heading", { name: "Page not found" }), path).toBeVisible();
        }
      });

      // ADR 0070: Contacts is for sale online, so Free gets its upsell, which leads to Billing.
      await test.step("Contacts shows its upsell, and 'Upgrade to Pro' leads to Billing", async () => {
        await page.goto(`/workspaces/${workspaceId}/contacts`, { waitUntil: "domcontentloaded" });
        const upsell = page.getByRole("region", { name: "Send each survey to the right people" });
        await expect(upsell).toBeVisible();
        await upsell.getByRole("link", { name: "Upgrade to Pro" }).click();
        await expect(page).toHaveURL(new RegExp(`${billingPath(organizationId)}$`));
      });

      await test.step("The billing page shows Hobby as Free, with a 7-day Pro trial to start", async () => {
        await page.goto(billingPath(organizationId));
        await expect(planCard(page, "Free").getByRole("button", { name: "Current plan" })).toBeVisible();
        await expect(
          planCard(page, "Pro").getByRole("button", { name: "Start a 7-day trial" })
        ).toBeVisible();
        await expect(page.getByRole("region", { name: "Experience Suite" })).toBeVisible();
      });

      await test.step("A trial already used elsewhere turns Pro's button into a purchase", async () => {
        // The trial itself is not created here: a subscription the staging webhook doesn't know makes it
        // fail, as a completed Checkout would. The refusal is what the server answers a second trial.
        await page.route("**/billing/pro-trials", (route) =>
          route.fulfill({
            status: 403,
            contentType: "application/problem+json",
            body: JSON.stringify({ title: "Forbidden", status: 403, detail: "trial_already_used" }),
          })
        );
        await planCard(page, "Pro").getByRole("button", { name: "Start a 7-day trial" }).click();
        await expect(
          page.getByText("A free trial has already been used for this email address.")
        ).toBeVisible();
        await expect(planCard(page, "Pro").getByRole("button", { name: "Upgrade now" })).toBeVisible();
      });

      await test.step("Choosing Pro opens a Stripe Checkout Session for Pro monthly", async () => {
        // The hand-off is the redirect itself; loading Stripe's hosted page would only add flake.
        await page.route("https://checkout.stripe.com/**", (route) => route.abort());
        const checkoutRequest = page.waitForRequest((request) =>
          request.url().startsWith("https://checkout.stripe.com/")
        );
        await planCard(page, "Pro").getByRole("button", { name: "Upgrade now" }).click();

        checkoutSessionId = /\/(cs_test_[A-Za-z0-9]+)/.exec((await checkoutRequest).url())?.[1] ?? null;
        expect(checkoutSessionId, "the Checkout URL names its session").not.toBeNull();

        const session = await stripeClient.checkout.sessions.retrieve(checkoutSessionId!, {
          expand: ["line_items.data.price.product"],
        });
        expect(session.customer).toBe(customer.id);
        expect(session.mode).toBe("subscription");
        expect(session.metadata).toMatchObject({
          organizationId,
          targetPlan: "pro",
          targetInterval: "monthly",
        });
        const prices = session.line_items?.data.map((item) => item.price) ?? [];
        expect(prices.length).toBeGreaterThan(0);
        for (const price of prices) {
          const product = price?.product as Stripe.Product | undefined;
          expect(price?.metadata.formbricks_catalog_plan ?? product?.metadata.formbricks_catalog_plan).toBe(
            "pro"
          );
          expect(price?.recurring?.interval).toBe("month");
        }
        expect(session.success_url).toContain(`/billing-confirmation?organizationId=${organizationId}`);
        expect(session.success_url).toContain("plan=pro");
        successUrl = session.success_url;
      });

      await test.step("Returning from Checkout shows the confirmation", async () => {
        // Where Stripe sends the customer after paying: the session's own success URL.
        await page.goto(successUrl!);
        await expect(page.getByText("Upgrade successful")).toBeVisible({ timeout: 30_000 });
      });
    } finally {
      // Cleanup must not mask the test's own result; a leftover carries `metadata.e2e` for a sweep.
      const warn = (what: string) => (error: unknown) =>
        console.warn(`billing.spec.ts: could not ${what} in the Stripe sandbox`, error);
      if (checkoutSessionId) {
        await stripeClient.checkout.sessions
          .expire(checkoutSessionId)
          .catch(warn("expire the Checkout Session"));
      }
      await stripeClient.customers.del(customer.id).catch(warn("delete the customer"));
    }
  });

  test("the billing page shows a running trial, an ending trial, an active plan and a scheduled cancellation", async ({
    page,
    users,
  }) => {
    requireStripeSandbox();
    const user = await users.create({ withoutWorkspace: true });
    const [trialRunning, trialEnding, active, cancelling] = await Promise.all([
      createCloudOrganization({ userId: user.id, name: "Trial running", stripeState: trialStripeState(10) }),
      createCloudOrganization({ userId: user.id, name: "Trial ending", stripeState: trialStripeState(2) }),
      createCloudOrganization({ userId: user.id, name: "Active", stripeState: paidStripeState("pro") }),
      createCloudOrganization({
        userId: user.id,
        name: "Cancelling",
        stripeState: paidStripeState("pro", {
          pendingChange: {
            type: "plan_change",
            targetPlan: "hobby",
            targetInterval: null,
            effectiveAt: new Date(Date.now() + 20 * DAY_MS).toISOString(),
          },
        }),
      }),
    ]);
    await user.login();

    const trialAlert = page.getByRole("status").filter({ hasText: /left in your trial/ });

    await test.step("Trial running: days left, the Trial badge and the way to pay now", async () => {
      await page.goto(billingPath(trialRunning.organizationId));
      await expect(trialAlert).toContainText("10 days left in your trial");
      await expect(trialAlert.getByRole("button", { name: "Unlock all Pro features" })).toBeVisible();
      const planLine = page.getByText("Your plan", { exact: true }).locator("xpath=..");
      await expect(planLine.getByText("Trial", { exact: true })).toBeVisible();
    });

    await test.step("Trial ending: the alert counts down the last days", async () => {
      await page.goto(billingPath(trialEnding.organizationId));
      await expect(trialAlert).toContainText("2 days left in your trial");
      await expect(trialAlert.getByRole("button", { name: "Unlock all Pro features" })).toBeVisible();
    });

    await test.step("Active: no trial, billing details to manage, cancelling at period end", async () => {
      await page.goto(billingPath(active.organizationId));
      const proCard = planCard(page, "Pro");
      await expect(proCard.getByText("Current", { exact: true })).toBeVisible();
      await expect(proCard.getByRole("button", { name: "Cancel at period end" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Manage card details & invoices" })).toBeVisible();
      await expect(trialAlert).toHaveCount(0);
    });

    await test.step("Cancelled at period end: the scheduled change and the way to keep the plan", async () => {
      await page.goto(billingPath(cancelling.organizationId));
      const scheduled = page.getByRole("status").filter({ hasText: "Scheduled plan change" });
      await expect(scheduled).toBeVisible();
      await expect(scheduled.getByRole("button", { name: "Keep current plan" })).toBeVisible();
    });
  });

  test("Pro shows its extra responses, a legacy plan is warned before it switches, and a contract sees its modules", async ({
    page,
    users,
  }) => {
    requireStripeSandbox();
    const user = await users.create({ withoutWorkspace: true });
    const [pro, scale, contract] = await Promise.all([
      createCloudOrganization({
        userId: user.id,
        name: "Pro",
        stripeState: paidStripeState("pro"),
        limits: { workspaces: 1, monthly: { responses: 1000, workflowRuns: null } },
      }),
      createCloudOrganization({
        userId: user.id,
        name: "Legacy Scale",
        stripeState: paidStripeState("scale", { features: ["rbac", "workflows", "contacts"] }),
        limits: { workspaces: 3, monthly: { responses: 5000, workflowRuns: null } },
      }),
      createCloudOrganization({
        userId: user.id,
        name: "Contract",
        stripeState: paidStripeState("pro", { plan: "custom", features: ["contract", "dashboards"] }),
      }),
    ]);
    await user.login();

    await test.step("Pro: responses included and extra this period, the price per 1,000 from Stripe", async () => {
      await page.goto(billingPath(pro.organizationId));
      await expect(page.getByText("Included this period", { exact: true })).toBeVisible();
      await expect(page.getByText("Extra responses this period", { exact: true })).toBeVisible();
      await expect(page.getByText("Price per 1,000 extra responses", { exact: true })).toBeVisible();
      await expect(page.getByRole("region", { name: "Experience Suite" })).toBeVisible();
    });

    await test.step("Legacy Scale: its own name, and switching to Pro warns what Pro lacks first", async () => {
      await page.goto(billingPath(scale.organizationId));
      const planLine = page.getByText("Your plan", { exact: true }).locator("xpath=..");
      await expect(planLine.getByText("Scale (legacy)", { exact: true })).toBeVisible();

      await planCard(page, "Pro").getByRole("button", { name: "Switch at period end" }).click();
      const warning = page.getByRole("dialog");
      await expect(warning.getByRole("heading", { name: "Switch to Pro?" })).toBeVisible();
      await expect(warning).toContainText("there is no way back");
      await expect(warning.getByText("Roles and teams", { exact: true })).toBeVisible();
      await expect(warning.getByText("Workflows", { exact: true })).toBeVisible();
      await expect(warning).toContainText("Workspaces");
      // Cancelling changes nothing: the warning is the last step before the switch.
      await warning.getByRole("button", { name: "Cancel" }).click();
      await expect(warning).toHaveCount(0);
    });

    await test.step("Contract: plan, usage, the portal and the module list; no plan picker or upsell", async () => {
      await page.goto(billingPath(contract.organizationId));
      await expect(page.getByRole("button", { name: "Manage card details & invoices" })).toBeVisible();
      await expect(page.getByText("Experience Suite features", { exact: true })).toBeVisible();
      const dashboardsRow = page.getByRole("row").filter({ hasText: "Dashboards" });
      await expect(dashboardsRow.getByText("Included", { exact: true })).toBeVisible();
      await expect(dashboardsRow.getByRole("link", { name: "Request feature" })).toHaveCount(0);
      const workflowsRow = page.getByRole("row").filter({ hasText: "Workflows" });
      await expect(workflowsRow.getByText("Not included", { exact: true })).toBeVisible();
      await expect(workflowsRow.getByRole("link", { name: "Request feature" })).toBeVisible();
      await expect(page.getByText("Choose your plan", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Experience Suite" })).toHaveCount(0);
    });
  });

  test("a paid plan opens gated features, and a trial keeps the ones it excludes locked", async ({
    page,
    users,
  }) => {
    const user = await users.create({ withoutWorkspace: true });
    const [paid, trialing] = await Promise.all([
      createCloudOrganization({ userId: user.id, name: "Scale", stripeState: paidStripeState("scale") }),
      // The trial carries the same entitlements: bulk invite stays locked because it is trialing.
      createCloudOrganization({
        userId: user.id,
        name: "Scale trial",
        stripeState: trialStripeState(10, "scale"),
      }),
    ]);
    await user.login();

    const openBulkInvite = async (organizationId: string) => {
      await page.goto(`/organizations/${organizationId}/settings/teams`);
      const inviteDialog = page.getByRole("dialog");
      await clickUntilVisible(page.getByRole("button", { name: "Invite member" }), inviteDialog);
      await inviteDialog.getByText("Bulk Invite", { exact: true }).click();
      return inviteDialog;
    };
    const bulkInvitePaywall = (dialog: ReturnType<Page["getByRole"]>) =>
      dialog.getByText("Invite your whole team at once from a CSV file.");

    await test.step("Paid: bulk invite opens", async () => {
      const dialog = await openBulkInvite(paid.organizationId);
      await expect(dialog.getByText("Download CSV template")).toBeVisible();
      await expect(bulkInvitePaywall(dialog)).toHaveCount(0);
    });

    await test.step("Trialing: bulk invite shows the upsell, which leads to billing", async () => {
      const dialog = await openBulkInvite(trialing.organizationId);
      await expect(bulkInvitePaywall(dialog)).toBeVisible();
      await expect(dialog.getByRole("link", { name: "Upgrade to Pro" })).toHaveAttribute(
        "href",
        billingPath(trialing.organizationId)
      );
    });

    // Last, because it stops the test where the instance's licence lacks Dashboards: on Cloud the plan
    // and the licence must both grant it. CI's licence does, so there it fails instead of skipping.
    await test.step("Paid: Dashboards open", async () => {
      await page.goto(`/workspaces/${paid.workspaceId}/dashboards`);
      await requireLicensedFeature(page, page.getByRole("button", { name: "New dashboard" }), "Dashboards");
    });
  });

  test("at the response cap the warning shows and responses are still collected; at the workspace cap a new workspace is refused", async ({
    page,
    users,
  }) => {
    const user = await users.create({ withoutWorkspace: true });
    const [capped, fullOfWorkspaces] = await Promise.all([
      createCloudOrganization({
        userId: user.id,
        name: "Response cap",
        stripeState: paidStripeState("pro"),
        limits: { workspaces: 3, monthly: { responses: 1, workflowRuns: null } },
      }),
      createCloudOrganization({
        userId: user.id,
        name: "Workspace cap",
        stripeState: hobbyStripeState(),
        limits: { workspaces: 1, monthly: { responses: 250, workflowRuns: null } },
      }),
    ]);
    const survey = await seedPublishedSurvey({
      workspaceId: capped.workspaceId,
      userId: user.id,
      data: { welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false } },
    });
    await seedResponse({ surveyId: survey.id });
    await user.login();

    await test.step("The workspace shows the monthly response limit is reached", async () => {
      await page.goto(`/workspaces/${capped.workspaceId}/surveys`);
      await expect(page.getByText("Limits Reached")).toBeVisible();
      await expect(page.getByText("You have reached your monthly response limit of 1.")).toBeVisible();
    });

    await test.step("A respondent can still answer the survey: Cloud bills overage instead of locking", async () => {
      await page.goto(`/s/${survey.id}`);
      await expect(page.getByText(OPEN_TEXT_PRESET_HEADLINE)).toBeVisible();
      await page.getByPlaceholder("Type your answer here...").fill("Over the cap");
      await page.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => prisma.response.count({ where: { surveyId: survey.id } })).toBe(2);
    });

    await test.step("Adding a workspace over the plan's cap shows the upgrade prompt", async () => {
      await page.goto(`/workspaces/${fullOfWorkspaces.workspaceId}/surveys`);
      const addWorkspace = page.getByRole("menuitemcheckbox", { name: "Add new workspace" });
      await clickUntilVisible(page.locator("#workspaceDropdownTrigger"), addWorkspace);
      await addWorkspace.click();
      const limitDialog = page.getByRole("dialog");
      await expect(limitDialog.getByText("You have reached your workspace limit (1).")).toBeVisible();
      await expect(limitDialog.getByRole("link", { name: "Upgrade" })).toHaveAttribute(
        "href",
        billingPath(fullOfWorkspaces.organizationId)
      );
    });

    await test.step("The server refuses the workspace too", async () => {
      const response = await page.request.post(
        `/api/internal/workspaces?organizationId=${fullOfWorkspaces.organizationId}`,
        { data: { name: "One too many" }, headers: SAME_ORIGIN_HEADERS }
      );
      expect(response.status(), await response.text()).toBe(403);
      expect(
        await prisma.workspace.count({ where: { organizationId: fullOfWorkspaces.organizationId } })
      ).toBe(1);
    });
  });
});
