import { type Page, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { clickUntilVisible } from "./utils/click-until";
import { requireLicensedFeature } from "./utils/helper";
import { createHubRecords, deleteHubTenant, isHubReachable } from "./utils/hub";

test.use({ trace: "retain-on-failure" });

const saveTopic = async (page: Page, action: string, label?: string, destination?: string) => {
  await page.getByRole("button", { name: action, exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  if (label) await dialog.getByLabel("Topic name", { exact: true }).fill(label);
  if (destination) {
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: destination, exact: true }).click();
  }
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes("/api/v3/taxonomy/topics") && response.request().method() !== "GET",
      { timeout: 20_000 }
    ),
    dialog
      .getByRole("button", { name: action === "Remove" ? "Remove" : "Save changes", exact: true })
      .click(),
  ]);
  expect(response.ok()).toBe(true);
  expect((await response.json()).data.revision).toBeGreaterThan(1);
  await expect(dialog).toBeHidden();
};

const reloadTopics = async (page: Page) => {
  const [tree] = await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/v3/taxonomy/topics?")),
    page.reload(),
  ]);
  expect(tree.status()).toBe(200);
};

test("an analyst generates, curates, refreshes and replaces Topics without losing live feedback @hub", async ({
  page,
  users,
}, testInfo) => {
  const hubReady = await isHubReachable();
  if (process.env.TOPICS_E2E_REQUIRED === "1") {
    expect(hubReady, "The required CI Hub/Taxonomy stack must be healthy").toBe(true);
  }
  test.skip(!hubReady, "Needs a running Hub API and Taxonomy worker.");
  // Each durable admission is recovered by the production one-minute River sweep.
  // This journey exercises four separate admissions and the finite Apply catch-up.
  test.setTimeout(8 * 60_000);
  const user = await users.create({ skipSurveySeed: true, workspaceName: "Topic lifecycle" });
  if (!user.workspaceId) throw new Error("The fixture requires a workspace");
  const workspaceId = user.workspaceId;
  await prisma.organization.update({
    where: { id: user.organizationId },
    data: { isAISmartToolsEnabled: true },
  });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: user.organizationId, name: "Original comments" },
  });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { workspaceId, feedbackDirectoryId: dataset.id },
  });
  try {
    await createHubRecords(
      Array.from({ length: 200 }, (_, index) => ({
        tenant_id: dataset.id,
        submission_id: randomUUID(),
        source_type: "csv",
        source_id: "topics-journey",
        field_id: "feedback",
        field_label: "What should improve?",
        field_type: "text" as const,
        value_text: `Delivery is slow and billing is confusing. Original comment ${index + 1}.`,
      })),
      4
    );
    await waitForAuthzedOutbox([workspaceId, dataset.id]);
    await user.login();
    const [eligibility] = await Promise.all([
      page.waitForResponse((response) => response.url().includes("/unify-feedback/taxonomy/fields?")),
      page.goto(`/workspaces/${workspaceId}/unify/taxonomy`),
    ]);
    expect(eligibility.status()).toBe(200);
    expect((await eligibility.json()).data.fields).toEqual(
      expect.arrayContaining([expect.objectContaining({ record_count: 200 })])
    );
    await expect
      .poll(
        async () => {
          const delivery = await prisma.taxonomyContextDelivery.findUnique({
            where: { feedbackDirectoryId: dataset.id },
            select: { desiredVersion: true, appliedVersion: true, leaseToken: true },
          });
          return Boolean(
            delivery && delivery.appliedVersion === delivery.desiredVersion && !delivery.leaseToken
          );
        },
        { message: "Seeded context must finish delivery before freezing initial generation", timeout: 30_000 }
      )
      .toBe(true);
    await test.step("generate from originals before embedding readiness", async () => {
      const generate = page.getByRole("button", { name: "Generate taxonomy", exact: true });
      await requireLicensedFeature(page, generate, "Topic labeling and Feedback Datasets");
      await expect(page.getByText("200 eligible original answers", { exact: true })).toBeVisible();
      const [started] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes("/api/v3/taxonomy/generate") && response.request().method() === "POST"
        ),
        generate.click(),
      ]);
      expect(started.status()).toBe(202);
      const { data: accepted } = await started.json();
      const jobId = accepted.id;
      expect(jobId).toBeTruthy();
      await expect
        .poll(
          async () => {
            const response = await page.request.get(
              "/api/v3/taxonomy/jobs/" + jobId + "?workspaceId=" + workspaceId + "&datasetId=" + dataset.id
            );
            expect(response.status()).toBe(200);
            const { data: job } = await response.json();
            return {
              state: job.state,
              phase: job.phase,
              completed: job.completed_count,
              discovered: job.discovery_completed_count,
              total: job.record_count,
              reason: job.reason,
            };
          },
          { timeout: 90_000 }
        )
        .toMatchObject({ state: "completed" });
      await expect(page.getByRole("button", { name: "Delivery", exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByRole("button", { name: "Billing", exact: true })).toBeVisible();
    });
    await test.step("curate stable Topics with all five edits", async () => {
      await page.getByRole("button", { name: "Delivery", exact: true }).click();
      await saveTopic(page, "Rename", "Shipping");
      await expect(page.getByRole("button", { name: "Shipping", exact: true })).toBeVisible();
      await saveTopic(page, "Add Topic", "Temporary");
      await page.getByRole("button", { name: "Temporary", exact: true }).click();
      await saveTopic(page, "Move", undefined, "Shipping");
      await page.getByRole("button", { name: "Temporary", exact: true }).click();
      await saveTopic(page, "Merge", undefined, "Billing");
      await expect(page.getByRole("button", { name: "Temporary", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Billing", exact: true }).click();
      await saveTopic(page, "Remove");
      await expect(page.getByRole("button", { name: "Billing", exact: true })).toHaveCount(0);
      await reloadTopics(page);
      await expect(page.getByRole("button", { name: "Shipping", exact: true })).toBeVisible();
    });
    await test.step("reload durable Refresh progress while the curated tree remains available", async () => {
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes("/api/v3/taxonomy/refresh") && response.request().method() === "POST"
        ),
        page.getByRole("button", { name: "Refresh", exact: true }).click(),
      ]);
      expect(response.status()).toBe(202);
      const { data: job } = await response.json();
      await reloadTopics(page);
      await expect(page.getByRole("button", { name: "Shipping", exact: true })).toBeVisible();
      await expect
        .poll(
          async () => {
            const progress = await page.request.get(
              `/api/v3/taxonomy/jobs/${job.id}?workspaceId=${workspaceId}&datasetId=${dataset.id}`
            );
            expect(progress.status()).toBe(200);
            return (await progress.json()).data.state;
          },
          { timeout: 90_000 }
        )
        .toBe("completed");
    });
    await test.step("recover a private draft after reload and explicitly apply it", async () => {
      await clickUntilVisible(
        page.getByRole("button", { name: "Start over", exact: true }),
        page.getByRole("dialog")
      );
      let dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Build draft", exact: true }).click();
      await expect(dialog.getByRole("button", { name: "Apply draft", exact: true })).toBeEnabled({
        timeout: 90_000,
      });
      await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
      await reloadTopics(page);
      await expect(page.getByRole("button", { name: "Shipping", exact: true })).toBeVisible();
      await clickUntilVisible(
        page.getByRole("button", { name: "Review draft", exact: true }),
        page.getByRole("dialog")
      );
      dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("button", { name: "Apply draft", exact: true })).toBeEnabled();
      await dialog.getByRole("button", { name: "Apply draft", exact: true }).click();
      await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
      await expect(page.getByRole("button", { name: "Delivery", exact: true })).toBeVisible({
        timeout: 90_000,
      });
      await expect(page.getByRole("button", { name: "Shipping", exact: true })).toHaveCount(0);
    });
    await test.step("discard another private draft without replacing the applied tree", async () => {
      const before = await page.request.get(
        `/api/v3/taxonomy/topics?workspaceId=${workspaceId}&datasetId=${dataset.id}`
      );
      expect(before.status()).toBe(200);
      const { data: live } = await before.json();
      await clickUntilVisible(
        page.getByRole("button", { name: "Start over", exact: true }),
        page.getByRole("dialog")
      );
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Build draft", exact: true }).click();
      await expect(dialog.getByRole("button", { name: "Apply draft", exact: true })).toBeEnabled({
        timeout: 90_000,
      });
      await dialog.getByRole("button", { name: "Discard draft", exact: true }).click();
      await expect(dialog).toBeHidden();
      const after = await page.request.get(
        `/api/v3/taxonomy/topics?workspaceId=${workspaceId}&datasetId=${dataset.id}`
      );
      expect(after.status()).toBe(200);
      expect((await after.json()).data.tree_id).toBe(live.tree_id);
      await expect(page.getByRole("button", { name: "Delivery", exact: true })).toBeVisible();
    });
    const screenshot = testInfo.outputPath("topics-complete-journey.png");
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach("Topics after Apply and Discard", { path: screenshot, contentType: "image/png" });
    await test.step("search original comments and continue a scored page in Comment Explorer", async () => {
      await page.getByRole("link", { name: "Comment Explorer", exact: true }).click();
      await page.getByPlaceholder("Describe the feedback you want to find").fill("delivery and billing");
      const searchResponse = page.waitForResponse((response) =>
        response.url().includes("/api/internal/feedback-records/search")
      );
      await page.getByRole("button", { name: "Search", exact: true }).click();
      expect((await searchResponse).status()).toBe(200);
      const comments = page.getByRole("article");
      await expect(comments).toHaveCount(20);
      await expect(comments.first()).toContainText("Original comment");
      await expect(comments.first()).toContainText("Match strength:");
      await page.getByRole("button", { name: "Load more comments", exact: true }).click();
      await expect(comments).toHaveCount(40);
      expect(new Set(await comments.allTextContents()).size).toBe(40);
      const explorer = testInfo.outputPath("comment-explorer-complete-journey.png");
      await page.screenshot({ path: explorer, fullPage: true });
      await testInfo.attach("Scored original comments with a second page", {
        path: explorer,
        contentType: "image/png",
      });
    });
  } finally {
    await deleteHubTenant(dataset.id);
    await prisma.organization.delete({ where: { id: user.organizationId } });
    await prisma.user.delete({ where: { id: user.id } });
  }
});
