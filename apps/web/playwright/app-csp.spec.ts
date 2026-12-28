import { type Page, type Response, expect } from "@playwright/test";
import { SENTRY_CLIENT_RUNTIME_CONFIG_KEY } from "@/lib/sentry/client-runtime-config";
import {
  EMBED_SURVEY_PREVIEW_HEADLINE,
  createEmbedSurveyPreviewEmailSurvey,
} from "@/modules/email/fixtures/embed-survey-preview-email-fixture";
import { test } from "./lib/fixtures";
import { logInThroughForm } from "./utils/auth-forms";
import { waitForAuthzedProjection } from "./utils/authzed";
import { clickUntilVisible } from "./utils/click-until";
import { collectCspViolations, expectNoCspViolations } from "./utils/sdk-host-page";
import { seedPublishedSurvey, seedResponse } from "./utils/seed";

/**
 * CSP gate for the app's own pages.
 *
 * Pages run scripts and `<style>` elements only with the nonce `proxy.ts` puts in each response's policy
 * (lib/csp/content-security-policy.ts). Next adds it to its own tags; everything else that creates one
 * (the survey renderer loader, toasts, Radix's scroll lock, charts, the email preview frame) has to pass
 * it on. Only a production build and a real browser show what still lacks it, so each journey asserts the
 * browser reported no violation, and the pages a scanner reaches signed out carry no 'unsafe-inline' and
 * no whole-scheme source.
 */

const directivesOf = (response: Response | null): Map<string, string[]> => {
  const policy = response?.headers()["content-security-policy"] ?? "";
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    })
  );
};

const gotoWithPolicy = async (page: Page, path: string) => {
  const response = await page.goto(path);
  expect(response?.status(), path).toBeLessThan(400);
  return { directives: directivesOf(response), headers: response?.headers() ?? {} };
};

test.describe("App CSP", () => {
  test("signed-out pages allow no inline code or whole scheme, and render with the nonce", async ({
    page,
  }) => {
    for (const path of ["/auth/login", "/auth/signup", "/auth/forgot-password"]) {
      await test.step(path, async () => {
        const cspConsoleMessages = await collectCspViolations(page);
        const { directives, headers } = await gotoWithPolicy(page, path);

        expect(directives.get("script-src")).toEqual(expect.arrayContaining(["'strict-dynamic'"]));
        for (const name of ["script-src", "style-src"]) {
          expect(directives.get(name), name).not.toContain("'unsafe-inline'");
        }
        for (const [name, sources] of directives) {
          expect(sources, name).not.toContain("https:");
        }
        // Report-only, but the browser fires the same event for it: no violation below means the default
        // policy accepted every script URL and markup string this page used.
        expect(headers["content-security-policy-report-only"]).toBe("require-trusted-types-for 'script'");
        expect(await page.evaluate(() => Boolean(window.trustedTypes?.defaultPolicy))).toBe(true);

        // Hydrated: the page's own scripts ran under the policy.
        await expect(
          page.getByRole("button", { name: /Log in with email|Continue with email|Reset/ }).first()
        ).toBeVisible();
        await expectNoCspViolations(page, cspConsoleMessages);
      });
    }
  });

  test("a violation reaches Sentry once, without the page's address or the value it blocked", async ({
    page,
    baseURL,
  }) => {
    // CI has no Sentry DSN. One on the app's own origin is allowed by connect-src, and is answered here.
    const dsn = new URL("/1", baseURL);
    dsn.username = "fixture";
    await page.addInitScript(({ key, config }) => Object.assign(window, { [key]: config }), {
      key: SENTRY_CLIENT_RUNTIME_CONFIG_KEY,
      config: { dsn: dsn.href },
    });
    const reports: string[] = [];
    await page.route("**/api/1/envelope/**", async (route) => {
      const body = route.request().postData() ?? "";
      if (body.includes('"csp.directive"')) reports.push(body);
      await route.fulfill({ json: {} });
    });

    await page.goto("/auth/login?email=s3cret");
    await expect(page.getByRole("button", { name: "Log in with email" })).toBeVisible();
    await page.evaluate(() => {
      const target = document.createElement("div");
      const blockTwice = ["a", "b"].map((name) => `https://blocked.example/${name}.png?s3cret`);
      for (const src of blockTwice) new Image().src = src;
      // Refused by the Trusted Types default policy, and still applied: the policy is report-only.
      target.innerHTML = "<p onclick='s3cret()'>s3cret</p>";
      if (!target.firstElementChild?.hasAttribute("onclick")) throw new Error("the markup was changed");
    });

    await expect.poll(() => reports.length).toBe(2);
    const sent = reports.join("\n");
    expect(sent).toContain("CSP blocked https://blocked.example (img-src)");
    expect(sent).toContain("CSP would block Element innerHTML (require-trusted-types-for)");
    expect(sent).not.toContain("s3cret");
  });

  test("a signed-in journey through a survey's summary, distribute dialog and embed previews raises no violation", async ({
    page,
    users,
  }) => {
    const timestamp = Date.now();
    const user = await users.create({
      email: `app-csp-${timestamp}@example.com`,
      name: `app-csp-${timestamp}`,
      workspaceName: "CSP Workspace",
    });
    if (!user.workspaceId) throw new Error("Workspace not seeded for test user");

    const fixture = createEmbedSurveyPreviewEmailSurvey();
    const survey = await seedPublishedSurvey({
      workspaceId: user.workspaceId,
      userId: user.id,
      name: `CSP Survey ${timestamp}`,
      elements: "none",
      data: {
        welcomeCard: fixture.welcomeCard,
        blocks: fixture.blocks,
        endings: fixture.endings,
      },
    });

    const cspConsoleMessages = await collectCspViolations(page);
    await user.login();

    const addDistribution = async (type: "Email embed" | "Website embed") => {
      await page.goto(`/workspaces/${user.workspaceId}/surveys/${survey.id}/distributions`);
      await page.getByRole("button", { name: "New distribution" }).click();
      await page.getByRole("menuitem", { name: type }).click();
      await expect(page).toHaveURL(/\/distributions\/[^/]+\/edit$/);
    };

    await test.step("an Email embed's preview", async () => {
      await addDistribution("Email embed");

      // A srcDoc frame inherits the page's policy, so its <style> needs the nonce too.
      const previewFrame = page.frameLocator('[data-testid="email-preview-frame"]');
      await expect(previewFrame.getByText("Apples", { exact: true })).toBeVisible();
      await expect(previewFrame.locator("body")).toHaveCSS("margin-top", "0px");
      await expectNoCspViolations(page, cspConsoleMessages);
    });

    await test.step("the sandboxed website preview loads the first question with Sentry enabled", async () => {
      // CI has no Sentry DSN. Exercise its real fetch instrumentation in the preview only.
      await page.addInitScript<typeof SENTRY_CLIENT_RUNTIME_CONFIG_KEY>((key) => {
        if (window !== window.top && location.pathname.startsWith("/s/")) {
          window[key] = { dsn: "https://fixture@sentry.invalid/1" };
        }
      }, SENTRY_CLIENT_RUNTIME_CONFIG_KEY);
      await addDistribution("Website embed");
      // Still a draft: its own link is closed, but the editor's preview shows the survey.
      const preview = page.frameLocator('iframe[title="Preview"]');
      const question = preview.getByText(EMBED_SURVEY_PREVIEW_HEADLINE);
      await expect(question).toBeVisible();
      expect(await question.evaluate(() => window.origin)).toBe("null");
      await expectNoCspViolations(page, cspConsoleMessages);
    });

    await test.step("the survey editor and its live preview", async () => {
      await page.goto(`/workspaces/${user.workspaceId}/surveys/${survey.id}/edit`);
      // The preview renders through the surveys bundle, which the loader runs as an inline script.
      await expect(page.locator("#fbjs").getByText(EMBED_SURVEY_PREVIEW_HEADLINE).first()).toBeVisible({
        timeout: 30_000,
      });
      await expectNoCspViolations(page, cspConsoleMessages);
    });

    await test.step("the link survey a respondent opens", async () => {
      const { directives } = await gotoWithPolicy(page, `/s/${survey.id}`);
      expect(directives.get("frame-ancestors")).toEqual(["*"]);

      await expect(page.locator("#fbjs").getByText("Apples", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.locator("#formbricks__css")).toHaveCount(1);
      await expectNoCspViolations(page, cspConsoleMessages);
    });
  });

  test("logging in loads the app as a new page, so survey images load from any host", async ({
    page,
    users,
  }) => {
    const name = `app-csp-login-${Date.now()}`;
    const user = await users.create({ email: `${name}@example.com`, name });
    const imageHost = "https://images.customer.example";
    const pixel = Buffer.from("R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==", "base64");
    await page.route(`${imageHost}/**`, (route) => route.fulfill({ contentType: "image/gif", body: pixel }));
    const loadsImage = () =>
      page.evaluate(
        (src) =>
          new Promise<boolean>((resolve) => {
            const image = new Image();
            image.onload = () => resolve(true);
            image.onerror = () => resolve(false);
            image.src = src;
          }),
        `${imageHost}/logo.gif?${Date.now()}`
      );

    await page.goto("/auth/login");
    expect(await loadsImage(), "the login page itself allows no such host").toBe(false);

    // `user.login()` waits for this too: before it, the app finds no organization for the user.
    await waitForAuthzedProjection(user.id);
    // The fixture's password is the user's name.
    await logInThroughForm(page, { email: `${name}@example.com`, password: name });
    await page.waitForURL(new RegExp(`/workspaces/${user.workspaceId}/`));
    expect(await loadsImage()).toBe(true);

    await page.goto(`/organizations/${user.organizationId}/settings/general`);
    expect(await loadsImage()).toBe(true);

    // A dead email-change link leaves the user signed in, so its "Log in" leads straight into the app.
    await page.goto("/verify-email-change?token=expired");
    await page.getByRole("link", { name: "Log in", exact: true }).click();
    await page.waitForURL(new RegExp(`/workspaces/${user.workspaceId}/`));
    expect(await loadsImage()).toBe(true);
  });

  test("a running response export outlives opening the editor", async ({ page, users }) => {
    const user = await users.create();
    if (!user.workspaceId) throw new Error("Workspace not seeded for test user");
    const seed = { workspaceId: user.workspaceId, userId: user.id };
    const draftName = `CSP Export Draft ${Date.now()}`;
    const [survey, draft] = await Promise.all([
      seedPublishedSurvey({ ...seed, name: "CSP Export" }),
      seedPublishedSurvey({ ...seed, name: draftName, status: "draft" }),
    ]);
    await seedResponse({ surveyId: survey.id, data: {} });
    let finishExport = () => {};
    const editorIsOpen = new Promise<void>((resolve) => (finishExport = resolve));
    await page.route(
      (url) => url.pathname === `/api/surveys/${survey.id}/export` && !url.search,
      async (route) => {
        await editorIsOpen;
        await route.continue();
      }
    );
    await user.login();

    await page.goto(`/workspaces/${user.workspaceId}/surveys/${survey.id}/responses`);
    await clickUntilVisible(page.getByTestId("fb__custom-filter-export"), page.getByTestId("export-modal"));
    const download = page.waitForEvent("download");
    await page.getByTestId("export-submit").click();
    // The window stays open with the progress, and may be closed meanwhile.
    const exportDialog = page.getByRole("dialog", { name: "Export options" });
    await expect(exportDialog.getByRole("button", { name: "Exporting…" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(exportDialog).toBeHidden();
    // The sidebar is collapsed here, so its links show an icon only.
    await page.getByRole("complementary").locator(`a[href$="/${user.workspaceId}/surveys"]`).last().click();
    await page.getByTestId("survey-list-table").getByRole("link", { name: draftName }).click();
    await page.waitForURL(`**/surveys/${draft.id}/edit`);

    finishExport();
    expect(await (await download).failure()).toBeNull();
  });

  test("the editor opens as a new page, whose policy allows the Cal.com host a survey sets", async ({
    page,
    users,
  }) => {
    const timestamp = Date.now();
    const user = await users.create({
      email: `app-csp-editor-${timestamp}@example.com`,
      name: `app-csp-editor-${timestamp}`,
      workspaceName: "CSP Editor Workspace",
    });
    if (!user.workspaceId) throw new Error("Workspace not seeded for test user");
    const name = `CSP Draft ${timestamp}`;
    const survey = await seedPublishedSurvey({
      workspaceId: user.workspaceId,
      userId: user.id,
      name,
      status: "draft",
    });
    const calHost = "https://cal.self-hosted.example";
    await page.route(`${calHost}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>Pick a time</p>" })
    );
    const cspConsoleMessages = await collectCspViolations(page);
    await user.login();

    const surveyList = `/workspaces/${user.workspaceId}/surveys`;
    const row = page.getByTestId("survey-list-table").getByRole("row").filter({ hasText: name });
    const menuTrigger = row.getByTestId("survey-dropdown-trigger");
    const editItem = page.getByRole("menuitem", { name: "Edit", exact: true });
    const expectEditorPage = async (open: () => Promise<void>, surveyId = "[^/]+") => {
      await page.goto(surveyList);
      const editorPath = new RegExp(String.raw`/surveys/${surveyId}/edit$`);
      // A client-side navigation makes no such request, and would keep the list's policy.
      const [response] = await Promise.all([
        page.waitForResponse(
          (candidate) =>
            candidate.request().isNavigationRequest() && editorPath.test(new URL(candidate.url()).pathname)
        ),
        open(),
      ]);
      expect(directivesOf(response).get("frame-src")).toContain("https:");
      await page.waitForURL(editorPath);
    };

    await test.step("from a draft's name in the survey list", async () => {
      await expectEditorPage(() => row.getByRole("link", { name }).click(), survey.id);
      await page.evaluate((src) => {
        const frame = document.createElement("iframe");
        frame.src = src;
        frame.title = "Cal";
        document.body.append(frame);
      }, `${calHost}/team/intro`);
      await expect(page.frameLocator('iframe[title="Cal"]').getByText("Pick a time")).toBeAttached();
      await expectNoCspViolations(page, cspConsoleMessages);
    });

    await test.step("from the row itself", () =>
      expectEditorPage(async () => {
        // The menu opening is what shows the list is hydrated; an earlier click on the row would be lost.
        await clickUntilVisible(menuTrigger, editItem);
        await page.keyboard.press("Escape");
        await expect(editItem).toBeHidden();
        await row.getByText("Draft", { exact: true }).click();
      }, survey.id));

    await test.step("from the row's menu", () =>
      expectEditorPage(async () => {
        await clickUntilVisible(menuTrigger, editItem);
        await editItem.click();
      }, survey.id));

    await test.step("from a new survey", () =>
      expectEditorPage(async () => {
        const startFromScratch = page.getByRole("menuitem", { name: "Start from scratch" });
        await clickUntilVisible(page.getByRole("button", { name: "New survey" }), startFromScratch);
        await startFromScratch.click();
      }));
  });
});
