import { type Page, expect, request } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { clickUntilVisible } from "./utils/click-until";
import { requireLicensedFeature } from "./utils/helper";

const saveGraph = async (page: Page, method: "POST" | "PATCH", click: () => Promise<void>) => {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes("/api/v3/knowledge-graphs") && response.request().method() === method
    ),
    click(),
  ]);
  expect(response.status()).toBe(method === "POST" ? 201 : 200);
};

const openGraph = async (page: Page, name: string) => {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes("/api/v3/knowledge-graphs/") && response.request().method() === "GET"
    ),
    clickUntilVisible(
      page.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "Manage", exact: true }),
      page.getByRole("dialog")
    ),
  ]);
  expect(response.status()).toBe(200);
};

/** Sections open collapsed; expanding the first one shows its items. */
const expandFirstSection = (page: Page) =>
  page.getByRole("dialog").getByRole("button", { name: "Expand", exact: true }).first().click();

test("an administrator manages business context, assignments and integration access", async ({
  page,
  users,
}) => {
  const user = await users.create({ skipSurveySeed: true, workspaceName: "Product feedback" });
  if (!user.workspaceId) throw new Error("The fixture must include a workspace");
  const support = await prisma.workspace.create({
    data: { organizationId: user.organizationId, name: "Support feedback" },
  });
  const shared = await prisma.feedbackDirectory.create({
    data: { organizationId: user.organizationId, name: "Customer comments" },
  });
  const detached = await prisma.feedbackDirectory.create({
    data: { organizationId: user.organizationId, name: "Retained comments" },
  });
  await prisma.feedbackDirectoryWorkspace.createMany({
    data: [user.workspaceId, support.id].map((workspaceId) => ({
      workspaceId,
      feedbackDirectoryId: shared.id,
    })),
  });
  await user.login();
  await page.goto(`/organizations/${user.organizationId}/settings/knowledge-graphs`);
  const create = page.getByRole("button", { name: "Create Knowledge Graph", exact: true });
  await requireLicensedFeature(page, create, "topic labeling and Knowledge Graphs");
  const name = "Support business context";
  await test.step("create a graph with a section and item", async () => {
    await clickUntilVisible(create, page.getByRole("dialog"));
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByRole("button", { name: "Add section", exact: true }).click();
    await dialog.getByLabel("Section 1 name", { exact: true }).fill("Products");
    await dialog.getByRole("button", { name: "Add item", exact: true }).click();
    await dialog.getByLabel("Item 1 name", { exact: true }).fill("Account");
    await dialog.getByLabel("Item 1 description", { exact: true }).fill("The customer sign-in area");
    await saveGraph(page, "POST", () => dialog.getByRole("button", { name: "Create", exact: true }).click());
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("row").filter({ hasText: name })).toBeVisible();
  });
  await test.step("reload and edit the persisted document", async () => {
    await page.reload();
    await openGraph(page, name);
    await expandFirstSection(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Item 1 description", { exact: true })).toHaveValue(
      "The customer sign-in area"
    );
    await dialog.getByLabel("Item 1 description", { exact: true }).fill("A customer's product account");
    await saveGraph(page, "PATCH", () => dialog.getByRole("button", { name: "Save", exact: true }).click());
    await expect(dialog).toBeHidden();
    await page.reload();
    await openGraph(page, name);
    await expandFirstSection(page);
    await expect(page.getByRole("dialog").getByLabel("Item 1 description", { exact: true })).toHaveValue(
      "A customer's product account"
    );
  });
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await test.step("import and export saved portable context", async () => {
    await openGraph(page, name);
    const dialog = page.getByRole("dialog");
    const content = {
      schemaVersion: 1,
      sections: [
        {
          id: "product",
          name: "商品",
          description: "Business terms",
          items: [{ id: "account", name: "Account", description: "Customer sign-in 🚀" }],
        },
      ],
    };
    const input = dialog.getByLabel("Import JSON", { exact: true });
    await expect(input).toBeAttached();
    await input.setInputFiles({
      name: "invalid.json",
      mimeType: "application/json",
      buffer: Buffer.from("{}"),
    });
    await expect(input).toHaveAccessibleDescription(/Choose a JSON file exported from Formbricks/);
    await input.setInputFiles({
      name: "context.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(content)),
    });
    await expandFirstSection(page);
    await expect(input).toHaveAccessibleDescription("");
    await expect(dialog.getByLabel("Item 1 description", { exact: true })).toHaveValue("Customer sign-in 🚀");
    await saveGraph(page, "PATCH", () => dialog.getByRole("button", { name: "Save", exact: true }).click());
    await expect(dialog).toBeHidden();
    await openGraph(page, name);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name: "Export JSON", exact: true }).click(),
    ]);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toEqual(content);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await openGraph(page, name);
    await expandFirstSection(page);
    await expect(dialog.getByLabel("Item 1 description", { exact: true })).toHaveValue("Customer sign-in 🚀");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  });
  await test.step("integration access follows the organization's Knowledge Graphs access", async () => {
    const origin = new URL(page.url()).origin;
    const headers = { origin, "sec-fetch-site": "same-origin" };
    const createKey = async (label: string, organizationAccess: Record<string, unknown>) => {
      const created = await page.request.post(
        `/api/internal/api-keys?organizationId=${user.organizationId}`,
        {
          headers,
          data: {
            label,
            organizationAccess,
            workspacePermissions: [{ workspaceId: user.workspaceId, permission: "manage" }],
          },
        }
      );
      expect(created.status()).toBe(201);
      const { data } = await created.json();
      return data as { id: string; apiKey: string };
    };
    const generic = await createKey("Access control integration", {
      accessControl: { read: true, write: true },
    });
    const reader = await createKey("Graph reader integration", {
      accessControl: { read: false, write: false },
      knowledgeGraphs: { read: true, write: false },
    });
    await waitForAuthzedOutbox([generic.id, reader.id]);
    const inventory = await page.request.get(
      `/api/v3/knowledge-graphs?organizationId=${user.organizationId}`
    );
    expect(inventory.status()).toBe(200);
    const { data: graphs } = await inventory.json();
    const graph = graphs.find(({ isDefault }: { isDefault: boolean }) => isDefault);
    expect(graph).toBeDefined();
    const machine = (apiKey: string) =>
      request.newContext({ baseURL: origin, extraHTTPHeaders: { "x-api-key": apiKey } });
    const graphPath = `/api/v3/knowledge-graphs/${graph.id}`;
    const [withoutFlag, withReadFlag] = await Promise.all([machine(generic.apiKey), machine(reader.apiKey)]);
    try {
      expect((await withoutFlag.get(graphPath)).status()).toBe(403);
      expect((await withReadFlag.get(graphPath)).status()).toBe(200);
      const rename = await withReadFlag.patch(graphPath, {
        data: { expectedUpdatedAt: graph.updatedAt, name: "Renamed by a reader" },
      });
      expect(rename.status()).toBe(403);
    } finally {
      await Promise.all([withoutFlag.dispose(), withReadFlag.dispose()]);
    }
  });
  await test.step("review and reassign a shared dataset group", async () => {
    const headers = { origin: new URL(page.url()).origin, "sec-fetch-site": "same-origin" };
    const inventory = await page.request.get(
      `/api/v3/knowledge-graphs?organizationId=${user.organizationId}`
    );
    expect(inventory.status()).toBe(200);
    const { data: graphs } = await inventory.json();
    const destinationId = graphs.find((graph: { name: string }) => graph.name === name).id;
    const previewPath = `/api/v3/knowledge-graphs/assignment-group/preview?organizationId=${user.organizationId}`;
    const target = { type: "workspace", id: user.workspaceId };
    const preview = await page.request.post(previewPath, { headers, data: { target } });
    expect(preview.status()).toBe(200);
    const { data: original } = await preview.json();
    expect(original.datasetIds).toEqual([shared.id]);
    const saved = await page.request.patch(
      `/api/v3/knowledge-graphs/assignment-group?organizationId=${user.organizationId}`,
      { headers, data: { target, knowledgeGraphId: destinationId, expectedGroupHash: original.hash } }
    );
    expect(saved.status()).toBe(200);
    const [assigned, retained] = await Promise.all([
      page.request.post(previewPath, { headers, data: { target } }),
      page.request.post(previewPath, { headers, data: { target: { type: "dataset", id: detached.id } } }),
    ]);
    expect(assigned.status()).toBe(200);
    expect(retained.status()).toBe(200);
    expect(await assigned.json()).toMatchObject({
      data: {
        knowledgeGraphId: destinationId,
        workspaceIds: [user.workspaceId, support.id].sort(),
        datasetIds: [shared.id],
      },
    });
    expect(await retained.json()).toMatchObject({
      data: { knowledgeGraphId: original.knowledgeGraphId, workspaceIds: [], datasetIds: [detached.id] },
    });
  });
  await test.step("review references and archive with an atomic replacement", async () => {
    // Archiving starts in the graph's settings and opens its own dialog on top.
    const dialog = page.getByRole("dialog", { name: "Archive Knowledge Graph", exact: true });
    const original = page.getByRole("row").filter({ hasText: "Default Knowledge Graph" });
    await openGraph(page, "Default Knowledge Graph");
    const archive = page
      .getByRole("dialog")
      .getByRole("button", { name: "Archive Knowledge Graph", exact: true });
    const [impact] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().includes("/archive") && response.request().method() === "GET"
      ),
      clickUntilVisible(archive, dialog),
    ]);
    expect(impact.status()).toBe(200);
    await expect(dialog.getByText("Retained comments", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("dialog", { name: "Default Knowledge Graph settings", exact: true })
    ).toBeVisible();
    await clickUntilVisible(archive, dialog);
    await expect(dialog.getByText("Retained comments", { exact: true })).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Archive and replace", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("combobox", { name: "Replacement Knowledge Graph", exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
    // Archiving succeeds independently of the next list read. Keep that read failed until the user retries.
    const listRoute = `**/api/v3/knowledge-graphs?organizationId=${user.organizationId}`;
    await page.route(listRoute, (route) =>
      route.fulfill({
        status: 403,
        contentType: "application/problem+json",
        json: { title: "Forbidden", status: 403, detail: "Archive list refresh unavailable" },
      })
    );
    const [result] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().includes("/archive") && response.request().method() === "POST"
      ),
      confirm.click(),
    ]);
    expect(result.status()).toBe(200);
    // Both dialogs close on the successful write, even while the list still has the archived graph.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("alert").filter({ hasText: "Archive list refresh unavailable" })
    ).toBeVisible();
    await page.unroute(listRoute);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(original).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: name }).getByText("Default", { exact: true })
    ).toBeVisible();
    await page.reload();
    await expect(original).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: name }).getByText("Default", { exact: true })
    ).toBeVisible();
  });
});
