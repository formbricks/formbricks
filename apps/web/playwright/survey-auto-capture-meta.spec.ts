import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { i18nValue } from "./utils/kitchen-sink";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

/**
 * **Auto-captured browser context, end to end (ENG-1841).**
 *
 * The unit suites prove each seam on its own: the renderer reads and freezes the runtime
 * (packages/surveys/src/lib/browser-context.test.ts), the schema accepts the fields
 * (packages/types/responses.test.ts), and the ingest routes re-list them through their whitelist
 * (the two client `responses/route.test.ts`). None of that proves the seams are connected — and the
 * failure mode is silent: a response is still created, just without the fields.
 *
 * So this walks the real chain once, on a link survey: browser → `/api/v2/client/.../responses` →
 * Postgres, then reads `response.meta` straight out of the database.
 *
 * A link survey is what a browser test can reach; the app-survey path (v1, chosen by the SDK when
 * the response carries a `userId`) is covered by the v1 route unit test instead.
 */

const QUESTION = "How did you hear about us?";

/** The campaign the respondent's link advertises, and which the renderer must read back off it. */
const UTM_QUERY =
  "utm_source=newsletter&utm_medium=email&utm_campaign=august-launch&utm_term=pricing&utm_content=hero-cta";

const seedSurvey = async (workspaceId: string, createdBy: string): Promise<string> => {
  const questions = [
    {
      id: createId(),
      type: "openText",
      headline: i18nValue(QUESTION),
      required: true,
      inputType: "text",
      placeholder: i18nValue("Type your answer here..."),
      charLimit: { enabled: false },
    },
  ];

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId: createdBy,
    name: "Auto-captured metadata survey",
    elements: questions as unknown as TLegacyQuestions,
    data: { welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false } },
  });

  return survey.id;
};

/** The response row is written asynchronously after submit, so poll rather than race it. */
const readStoredMeta = async (surveyId: string): Promise<Record<string, unknown>> => {
  let meta: Record<string, unknown> | undefined;

  await expect
    .poll(
      async () => {
        const response = await prisma.response.findFirst({
          where: { surveyId },
          orderBy: { createdAt: "desc" },
          select: { meta: true },
        });
        meta = (response?.meta ?? undefined) as Record<string, unknown> | undefined;
        return meta?.pagePath ?? null;
      },
      { timeout: 20000, message: "No response with an auto-captured pagePath was stored" }
    )
    .not.toBeNull();

  return meta ?? {};
};

const submitAnswer = async (page: Page, answer: string): Promise<void> => {
  await expect(page.getByText(QUESTION)).toBeVisible();
  await page.getByPlaceholder("Type your answer here...").fill(answer);
  await page.getByRole("button", { name: "Finish" }).click();
  // The renderer shows "Sending responses…" until the ingest POST resolves, and the ending card only
  // after. The default 5s is not enough for the first submission of a run, so wait for the real
  // signal rather than a fixed sleep.
  await expect(page.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: 60000 });
};

test.describe("Auto-captured browser context on responses @slow", () => {
  test("stores page, UTM, viewport, screen and timezone on the response, and shows them in the product", async ({
    page,
    users,
  }) => {
    const owner = await users.create({ skipSurveySeed: true });
    if (!owner.workspaceId) throw new Error("users.create() did not return a workspaceId");
    const surveyId = await seedSurvey(owner.workspaceId, owner.id);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/s/${surveyId}?${UTM_QUERY}`);
    await submitAnswer(page, "From the newsletter");

    // Kept, not discarded: the popover assertions below compare against what was actually stored.
    const meta = await test.step("the stored response carries the captured context", async () => {
      const stored = await readStoredMeta(surveyId);

      // The page the respondent answered on. On a link survey this is the Formbricks-hosted survey
      // page itself. `url` carries the whole thing including the query; `pagePath` is the query-free
      // page identity. There is no `pageUrl` - it read the same `location.href` as `url`.
      expect(stored.url).toContain(`/s/${surveyId}`);
      expect(stored.url).toContain("utm_source=newsletter");
      expect(stored.pagePath).toBe(`/s/${surveyId}`);

      // Campaign attribution, parsed off that same query string.
      expect(stored.utmSource).toBe("newsletter");
      expect(stored.utmMedium).toBe("email");
      expect(stored.utmCampaign).toBe("august-launch");
      expect(stored.utmTerm).toBe("pricing");
      expect(stored.utmContent).toBe("hero-cta");

      // Viewport is the window the survey was rendered into; screen is the device behind it.
      expect(stored.viewportWidth).toBe(1280);
      expect(stored.viewportHeight).toBeGreaterThan(0);
      expect(stored.screenWidth).toBeGreaterThan(0);
      expect(stored.screenHeight).toBeGreaterThan(0);

      // An IANA zone name, not a numeric offset — `Europe/Berlin` on a developer machine, `UTC` on a
      // CI container. Both are valid zone names; `+02:00` would not be, and is what this rules out.
      expect(stored.timezone).toMatch(/^[A-Za-z][A-Za-z0-9+_-]*(\/[A-Za-z0-9+_-]+)*$/);

      // The server-derived half is untouched by any of this: `userAgent` is still parsed from the
      // request header by UAParser, not taken from anything the page sent.
      expect((stored.userAgent as Record<string, unknown>).browser).toBeTruthy();
      // `source` is only set when the link carries an explicit `?source=`, which this one does not.
      expect(stored).not.toHaveProperty("source");
      return stored;
    });

    // ENG-2540. ENG-1841 captures twelve fields on every response and, until this, none of them were
    // visible anywhere: an author could only reach them by exporting. The step above proves the values
    // reach Postgres; this one proves an author can see them.
    await test.step("the stored values show in the response's Metadata popover", async () => {
      await owner.login();
      await page.goto(`/workspaces/${owner.workspaceId}/surveys/${surveyId}/responses`);

      // The response card lives in the response modal, and the table is the default view: clicking a row
      // opens that response (`ListTable`'s row click), except on its checkbox, links and buttons. The match
      // count is fetched on the client, so once it shows the row's click handler is attached.
      await expect(page.getByTestId("table-match-count")).toHaveText("1 result", { timeout: 60000 });
      await page.getByRole("cell", { name: "Anonymous" }).click();

      // Only the values are asserted here. The labels and the column toggles are logic, unit-tested
      // in `field-display.test.ts` (`getReservedFieldLabel`) and `column-state.test.ts`
      // (`reconcileColumnOrder`, `seedReservedColumnVisibility`).
      const metadata = page.getByRole("button", { name: "Metadata" }).first();
      await expect(metadata).toBeVisible({ timeout: 60000 });
      await metadata.click();

      const popover = page.getByRole("dialog", { name: "Metadata" });
      await expect(popover).toBeVisible();
      // Read back off the stored response rather than hard-coded, so the display is checked against
      // what capture actually wrote.
      await expect(popover.getByText(String(meta.utmSource), { exact: true })).toBeVisible();
      await expect(popover.getByText(String(meta.pagePath), { exact: true })).toBeVisible();
      await expect(popover.getByText(String(meta.timezone), { exact: true })).toBeVisible();
      await expect(popover.getByText(String(meta.viewportWidth), { exact: true }).first()).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(popover).toBeHidden();
    });
  });
});
