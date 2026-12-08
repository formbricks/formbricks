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
      page.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "Edit", exact: true }),
      page.getByRole("dialog")
    ),
  ]);
  expect(response.status()).toBe(200);
};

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
    await dialog.getByLabel("Knowledge Graph name", { exact: true }).fill(name);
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
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Item 1 description", { exact: true })).toHaveValue(
      "The customer sign-in area"
    );
    await dialog.getByLabel("Item 1 description", { exact: true }).fill("A customer's product account");
    await saveGraph(page, "PATCH", () => dialog.getByRole("button", { name: "Save", exact: true }).click());
    await expect(dialog).toBeHidden();
    await page.reload();
    await openGraph(page, name);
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
      name: "context.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(content)),
    });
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
    await expect(dialog.getByLabel("Item 1 description", { exact: true })).toHaveValue("Customer sign-in 🚀");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  });
  await test.step("grant and revoke a named graph for an integration", async () => {
    const origin = new URL(page.url()).origin;
    const headers = { origin, "sec-fetch-site": "same-origin" };
    const created = await page.request.post(`/api/internal/api-keys?organizationId=${user.organizationId}`, {
      headers,
      data: {
        label: "Graph integration",
        organizationAccess: { accessControl: { read: true, write: true } },
        workspacePermissions: [{ workspaceId: user.workspaceId, permission: "manage" }],
      },
    });
    expect(created.status()).toBe(201);
    const { data: credential } = await created.json();
    await waitForAuthzedOutbox([credential.id]);
    const inventory = await page.request.get(
      `/api/v3/knowledge-graphs?organizationId=${user.organizationId}`
    );
    expect(inventory.status()).toBe(200);
    const { data: graphs } = await inventory.json();
    const graph = graphs.find(({ isDefault }: { isDefault: boolean }) => isDefault);
    expect(graph).toBeDefined();
    const machine = await request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { "x-api-key": credential.apiKey },
    });
    const graphPath = `/api/v3/knowledge-graphs/${graph.id}`;
    try {
      expect((await machine.get(graphPath)).status()).toBe(403);
      const entry = page.getByRole("button", { name: "Credential access", exact: true });
      await expect(entry).toBeVisible();
      const dialog = page.getByRole("dialog");
      const open = async () => {
        const [choices] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url().includes("/knowledge-graph-credentials/options?") &&
              response.request().method() === "GET"
          ),
          clickUntilVisible(entry, dialog),
        ]);
        expect(choices.status()).toBe(200);
        await dialog.getByRole("radio", { name: /Graph integration/ }).check();
        const [savedAccess] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url().includes(`/knowledge-graph-credentials/apiKey/${credential.id}`) &&
              response.request().method() === "GET"
          ),
          dialog.getByRole("button", { name: "Edit graph access", exact: true }).click(),
        ]);
        expect(savedAccess.status()).toBe(200);
      };
      const save = async () => {
        const [response] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url().includes(`/knowledge-graph-credentials/apiKey/${credential.id}`) &&
              response.request().method() === "PATCH"
          ),
          dialog.getByRole("button", { name: "Save access", exact: true }).click(),
        ]);
        expect(response.status()).toBe(200);
        await expect(dialog).toBeHidden();
      };
      await open();
      const permission = dialog.getByRole("combobox", { name: `Access to ${graph.name}`, exact: true });
      await permission.click();
      await page.getByRole("option", { name: "Read", exact: true }).click();
      await save();
      expect((await machine.get(graphPath)).status()).toBe(200);
      await open();
      await permission.click();
      await page.getByRole("option", { name: "No access", exact: true }).click();
      await save();
      expect((await machine.get(graphPath)).status()).toBe(403);
    } finally {
      await machine.dispose();
    }
  });
  await test.step("review and reassign a shared dataset group", async () => {
    const dialog = page.getByRole("dialog");
    const inventory = await page.request.get(
      `/api/v3/knowledge-graphs?organizationId=${user.organizationId}`
    );
    expect(inventory.status()).toBe(200);
    const { data: graphs } = await inventory.json();
    const destinationId = graphs.find((graph: { name: string }) => graph.name === name).id;
    const manage = page.getByRole("button", { name: "Manage assignments", exact: true });
    await expect(manage).toBeVisible();
    const [targets] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes("/knowledge-graph-assignment-targets?") &&
          response.request().method() === "GET"
      ),
      clickUntilVisible(manage, dialog),
    ]);
    expect(targets.status()).toBe(200);
    const workspace = dialog.getByRole("radio", { name: /Product feedback/ });
    await expect(workspace).toBeVisible();
    await workspace.check();
    const [preview] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes("/assignment-group/preview") && response.request().method() === "POST"
      ),
      dialog.getByRole("button", { name: "Review affected group", exact: true }).click(),
    ]);
    expect(preview.status()).toBe(200);
    const { data: original } = await preview.json();
    await expect(dialog.getByText("Product feedback", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Support feedback", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Customer comments", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Retained comments", { exact: true })).toHaveCount(0);
    await dialog.getByRole("combobox", { name: "Destination Knowledge Graph", exact: true }).click();
    await page.getByRole("option", { name: name, exact: true }).click();
    const [saved] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().includes("/assignment-group?") && response.request().method() === "PATCH"
      ),
      dialog.getByRole("button", { name: "Reassign group", exact: true }).click(),
    ]);
    expect(saved.status()).toBe(200);
    await expect(dialog).toBeHidden();
    const headers = { origin: new URL(page.url()).origin, "sec-fetch-site": "same-origin" };
    const previewPath = `/api/v3/knowledge-graphs/assignment-group/preview?organizationId=${user.organizationId}`;
    const [assigned, retained] = await Promise.all([
      page.request.post(previewPath, {
        headers,
        data: { target: { type: "workspace", id: user.workspaceId } },
      }),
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
    const dialog = page.getByRole("dialog");
    const original = page.getByRole("row").filter({ hasText: "Default Knowledge Graph" });
    const archive = original.getByRole("button", { name: "Archive", exact: true });
    await expect(archive).toBeVisible();
    const [impact] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().includes("/archive") && response.request().method() === "GET"
      ),
      clickUntilVisible(archive, dialog),
    ]);
    expect(impact.status()).toBe(200);
    await expect(dialog.getByText("Retained comments", { exact: true })).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Archive and replace", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("combobox", { name: "Replacement Knowledge Graph", exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
    const [result] = await Promise.all([
      page.waitForResponse(
        (response) => response.url().includes("/archive") && response.request().method() === "POST"
      ),
      confirm.click(),
    ]);
    expect(result.status()).toBe(200);
    await expect(dialog).toBeHidden();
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
