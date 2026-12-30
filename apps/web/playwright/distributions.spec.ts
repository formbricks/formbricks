import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import {
  DISTRIBUTIONS_TABLE,
  DISTRIBUTION_QUESTION,
  openDistributionsTab,
  seedDistributionsSurvey,
} from "./utils/distributions";
import { CARD_TIMEOUT, answer, answerBox, expectEndingCard } from "./utils/link-survey";
import { SEEDED_ENDING_HEADLINE } from "./utils/seed";
import { tableRow } from "./utils/table-toolbar";

/**
 * Distributions (ENG-8348 to ENG-8352). The tab: the row menu's status moves, the Show archived switch and
 * the delete rules, against the real routes. Which items a row offers is unit-tested in `row-menu.test.ts`;
 * this checks the menu, the API and the list stay in step. That only a link survey has the tab is
 * unit-tested in `survey-distributions.test.ts`.
 *
 * The editors: each kind of distribution is made from the New distribution menu and answered through, in one
 * walk. What the Link editor saves is unit-tested in `link-editor-form.test.ts` and
 * `use-draft-autosave.test.ts`, which cards an editor shows in `editor-layout.test.ts`, the share URLs in
 * `social-share.test.ts`, and the embeds' code in `website-embed.test.ts` and `email-embed-html.link.test.ts`.
 */

const openRowMenu = async (page: Page, name: string) => {
  await tableRow(page, DISTRIBUTIONS_TABLE, name).getByRole("button", { name: "Open options" }).click();
};

/**
 * Picks a row menu item and waits for its toast, so the write has landed before the list is read. Pausing or
 * archiving a live distribution asks first.
 */
const runRowAction = async (page: Page, name: string, item: string, toast: string) => {
  await openRowMenu(page, name);
  await page.getByRole("menuitem", { name: item }).click();
  if (item === "Pause" || item === "Archive") {
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("won't be able to finish");
    await dialog.getByRole("button", { name: item }).click();
  }
  await expect(page.getByText(toast)).toBeVisible();
};

const statusOf = async (id: string) =>
  (await prisma.distribution.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

test.describe("Distributions tab", () => {
  test("the Distribute button opens the tab, which lists the Survey link first", async ({ page, users }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    await addLink("Newsletter");
    await user.login();

    await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
    await page.getByRole("link", { name: "Distribute" }).click();
    await expect(page).toHaveURL(/\/distributions$/);
    await expect(page.getByRole("link", { name: "Distribute" })).toHaveCount(0);

    const rows = page.getByTestId(DISTRIBUTIONS_TABLE).getByRole("row");
    // The header row, then the Survey link, then the Link made after it.
    await expect(rows.nth(1)).toContainText("Survey link");
    await expect(rows.nth(2)).toContainText("Newsletter");
  });

  test("pausing and resuming a Link", async ({ page, users }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    const link = await addLink("Newsletter");
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await runRowAction(page, "Newsletter", "Pause", "Distribution paused");
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Paused");
    expect(await statusOf(link.id)).toBe("paused");

    await runRowAction(page, "Newsletter", "Resume", "Distribution resumed");
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Active");
    expect(await statusOf(link.id)).toBe("active");
  });

  test("pausing and resuming the Survey link from its page", async ({ page, users }) => {
    const { user, workspaceId, surveyId } = await seedDistributionsSurvey(users);
    const surveyLink = await prisma.distribution.findFirstOrThrow({
      where: { surveyId, isSurveyLink: true },
      select: { id: true },
    });
    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/distributions/${surveyLink.id}`);

    await page.getByRole("button", { name: "Pause", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("won't be able to finish");
    await dialog.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByText("Distribution paused")).toBeVisible();
    expect(await statusOf(surveyLink.id)).toBe("paused");

    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(page.getByText("Distribution resumed")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    expect(await statusOf(surveyLink.id)).toBe("active");
  });

  test("an archived Link shows only with Show archived, and unarchives as paused", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    const link = await addLink("Newsletter");
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await runRowAction(page, "Newsletter", "Archive", "Distribution archived");
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toHaveCount(0);
    expect(await statusOf(link.id)).toBe("archived");

    await page.getByRole("switch", { name: "Show archived" }).click();
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Archived");

    await openRowMenu(page, "Newsletter");
    await expect(page.getByRole("menuitem")).toHaveText(["Unarchive", "Delete"]);
    await page.getByRole("menuitem", { name: "Unarchive" }).click();
    await expect(page.getByText("Distribution unarchived")).toBeVisible();
    await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter")).toContainText("Paused");
    expect(await statusOf(link.id)).toBe("paused");
  });

  test("delete: never the Survey link, not with responses, and a Link's invites go with it", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId, addLink } = await seedDistributionsSurvey(users);
    const answered = await addLink("Answered");
    await prisma.response.create({ data: { surveyId, distributionId: answered.id, finished: true } });
    const invited = await addLink("Partner panel");
    for (const n of [1, 2]) {
      await prisma.surveyInvite.create({
        data: {
          surveyId,
          workspaceId,
          distributionId: invited.id,
          tokenHash: `e2e-${invited.id}-${n}`,
          tokenEncrypted: "encrypted",
          source: "api",
        },
      });
    }
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await test.step("the Survey link has no Archive or Delete", async () => {
      await openRowMenu(page, "Survey link");
      await expect(page.getByRole("menuitem", { name: "Pause" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Archive" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
      await page.keyboard.press("Escape");
    });

    await test.step("a Link with responses can't be deleted", async () => {
      await openRowMenu(page, "Answered");
      await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
      await page.keyboard.press("Escape");
    });

    await test.step("deleting a Link says how many invites go with it", async () => {
      await openRowMenu(page, "Partner panel");
      await page.getByRole("menuitem", { name: "Delete" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Delete “Partner panel”?");
      await expect(dialog).toContainText("This also deletes 2 invites. Their links stop working.");
      await dialog.getByRole("button", { name: "Delete" }).click();
      await expect(page.getByText("Distribution deleted")).toBeVisible();
      await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Partner panel")).toHaveCount(0);
      expect(await prisma.distribution.count({ where: { id: invited.id } })).toBe(0);
      expect(await prisma.surveyInvite.count({ where: { distributionId: invited.id } })).toBe(0);
    });
  });
});

test.describe("Distribution editors", () => {
  test("a new Link: a draft until published, then its PIN applies while the Survey link stays open", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId } = await seedDistributionsSurvey(users);
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await page.getByRole("button", { name: "New distribution" }).click();
    await page.getByRole("menuitem", { name: "Link" }).click();
    await expect(page).toHaveURL(/\/distributions\/[^/]+\/edit$/);
    const linkId = /\/distributions\/([^/]+)\/edit$/.exec(page.url())?.[1] ?? "";
    const stored = () => prisma.distribution.findUniqueOrThrow({ where: { id: linkId } });
    expect(await stored()).toMatchObject({ type: "link", status: "draft", isSurveyLink: false });

    await test.step("a draft saves on its own; its link isn't open yet", async () => {
      await page.getByRole("textbox", { name: "Distribution name" }).fill("Newsletter");
      await page.getByRole("switch", { name: "Protect with a PIN" }).click();
      await page.getByPlaceholder("Add a four digit PIN").fill("4321");
      await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
      await expect.poll(async () => (await stored()).pin).toBe("4321");
      expect((await stored()).name).toBe("Newsletter");

      const visitor = await page.context().newPage();
      await visitor.goto(`/s/${linkId}`);
      await expect(visitor.getByText("This survey isn't open yet.")).toBeVisible({ timeout: CARD_TIMEOUT });
      await visitor.close();
    });

    await test.step("respondents can finish later unless it is switched off, for as long as is picked", async () => {
      const finishLater = page.getByRole("switch", { name: /Allow respondents to finish later/ });
      await expect(finishLater).toBeChecked();
      await expect(page.getByText("Invites can always be finished later, until they expire.")).toBeVisible();
      await page.getByRole("combobox", { name: "Incomplete survey responses" }).click();
      await page.getByRole("option", { name: "When the browser closes" }).click();
      await expect(page.getByText("This ends after 24 hours at the latest")).toBeVisible();
      await expect
        .poll(async () => (await stored()).finishLater)
        .toEqual({ enabled: true, duration: "browserClose" });
    });

    await test.step("Back leads to the list, where a draft opens in its editor", async () => {
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page).toHaveURL(/\/distributions$/);
      await tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter").getByText("Newsletter").click();
      await expect(page).toHaveURL(new RegExp(`/distributions/${linkId}/edit$`));
      await expect(page.getByRole("textbox", { name: "PIN" })).toHaveValue("4321");
    });

    await test.step("Publish makes it live", async () => {
      await page.getByRole("button", { name: "Publish" }).click();
      await expect(page.getByText("Distribution published")).toBeVisible();
      expect((await stored()).status).toBe("active");
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
    });

    const visitor = await page.context().newPage();

    await test.step("the new Link asks for its PIN, then takes a response", async () => {
      await visitor.goto(`/s/${linkId}`);
      await expect(visitor.getByText("This survey is protected. Enter the PIN below.")).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(visitor, DISTRIBUTION_QUESTION)).toHaveCount(0);
      await visitor.getByRole("textbox", { name: "Digit 1 of 4" }).click();
      await visitor.keyboard.type("4321");
      await answer(visitor, DISTRIBUTION_QUESTION, "Through the new Link");
      await expectEndingCard(visitor, SEEDED_ENDING_HEADLINE);
      await expect
        .poll(() => prisma.response.count({ where: { surveyId, distributionId: linkId, finished: true } }))
        .toBe(1);
    });

    await test.step("the Survey link still opens without a PIN", async () => {
      await visitor.goto(`/s/${surveyId}`);
      await answer(visitor, DISTRIBUTION_QUESTION, "Through the Survey link");
      await expectEndingCard(visitor, SEEDED_ENDING_HEADLINE);
    });
    await visitor.close();

    await test.step("a live Link opens on its page, with its link to copy", async () => {
      await openDistributionsTab(page, workspaceId, surveyId);
      await tableRow(page, DISTRIBUTIONS_TABLE, "Newsletter").getByText("Newsletter").click();
      await expect(page).toHaveURL(new RegExp(`/distributions/${linkId}$`));
      await expect(page.getByTestId("distribution-link-input")).toHaveValue(new RegExp(`/s/${linkId}$`));
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/distributions/${linkId}/edit$`));
    });

    await test.step("on a live Link, edits wait for Save changes and leaving asks first", async () => {
      await page.getByRole("radio", { name: /Only people with an invite/ }).click();
      await expect(page.getByRole("dialog")).toContainText("Change who may answer?");
      await page.getByRole("button", { name: "Change", exact: true }).click();
      expect((await stored()).access).toBe("anyone");
      // Invites can always be continued, so the switch is locked on and its lock says so.
      const finishLater = page.getByRole("switch", { name: /Allow respondents to finish later/ });
      await expect(finishLater).toBeDisabled();
      await expect(finishLater).toBeChecked();
      await expect(
        page.getByRole("button", { name: "Invites can always be finished later, until they expire." })
      ).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Incomplete survey responses" })).toHaveCount(0);

      await page.getByRole("button", { name: "Back" }).click();
      await expect(page.getByRole("dialog")).toContainText("Discard unsaved changes?");
      await page.getByRole("button", { name: "Keep editing" }).click();

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Changes saved")).toBeVisible();
      expect((await stored()).access).toBe("invite_only");
    });

    await test.step("an invite-only Link's page has no link to copy: opened bare, it refuses everyone", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/distributions/${linkId}`);
      await expect(page.getByText("Only people with an invite can answer through this link.")).toBeVisible();
      await expect(page.getByTestId("distribution-link-input")).toHaveCount(0);
    });
  });

  test("a QR code: downloaded as a draft, not open until published, then answered under it", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId } = await seedDistributionsSurvey(users);
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await page.getByRole("button", { name: "New distribution" }).click();
    await page.getByRole("menuitem", { name: "QR code" }).click();
    await expect(page).toHaveURL(/\/distributions\/[^/]+\/edit$/);
    const qrId = /\/distributions\/([^/]+)\/edit$/.exec(page.url())?.[1] ?? "";
    const stored = () => prisma.distribution.findUniqueOrThrow({ where: { id: qrId } });
    expect(await stored()).toMatchObject({ type: "qr_code", status: "draft", name: "QR code" });
    // A QR code holds no invites, so its editor doesn't ask who may answer.
    await expect(page.getByText("Who may answer", { exact: true })).toHaveCount(0);

    await test.step("the draft's QR code downloads, and its link isn't open yet", async () => {
      await expect(page.getByText(`/s/${qrId}`)).toBeVisible();
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download QR code" }).click();
      expect((await download).suggestedFilename()).toBe("qr-code.png");

      const visitor = await page.context().newPage();
      await visitor.goto(`/s/${qrId}`);
      await expect(visitor.getByText("This survey isn't open yet.")).toBeVisible({ timeout: CARD_TIMEOUT });
      await visitor.close();
    });

    await test.step("once published, its link takes a response stored under it", async () => {
      await page.getByRole("button", { name: "Publish" }).click();
      await expect(page.getByText("Distribution published")).toBeVisible();

      const visitor = await page.context().newPage();
      await visitor.goto(`/s/${qrId}`);
      await answer(visitor, DISTRIBUTION_QUESTION, "Scanned at the stand");
      await expectEndingCard(visitor, SEEDED_ENDING_HEADLINE);
      await expect
        .poll(() => prisma.response.count({ where: { surveyId, distributionId: qrId, finished: true } }))
        .toBe(1);
      await visitor.close();
    });
  });

  test("a Social post: its page shares the link tagged with each network", async ({ page, users }) => {
    const { user, workspaceId, surveyId } = await seedDistributionsSurvey(users);
    await user.login();
    await openDistributionsTab(page, workspaceId, surveyId);

    await page.getByRole("button", { name: "New distribution" }).click();
    await page.getByRole("menuitem", { name: "Social post" }).click();
    await expect(page).toHaveURL(/\/distributions\/[^/]+\/edit$/);
    const postId = /\/distributions\/([^/]+)\/edit$/.exec(page.url())?.[1] ?? "";
    await expect(page.getByText("Share card", { exact: true })).toBeVisible();
    await expect(page.getByText("Who may answer", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page.getByText("Distribution published")).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page).toHaveURL(new RegExp(`/distributions/${postId}$`));
    // Only a Link's page has its address to copy; a post is shared with its buttons.
    await expect(page.getByRole("button", { name: "LinkedIn", exact: true })).toBeVisible();
    await expect(page.getByTestId("distribution-link-input")).toHaveCount(0);

    // The networks' share pages are answered locally: the test only reads what each button opens.
    const networks = [
      { name: "LinkedIn", source: "linkedin", host: "https://www.linkedin.com/**", param: "url" },
      { name: "Threads", source: "threads", host: "https://www.threads.net/**", param: "text" },
      { name: "Facebook", source: "facebook", host: "https://www.facebook.com/**", param: "u" },
      { name: "Reddit", source: "reddit", host: "https://www.reddit.com/**", param: "url" },
      { name: "X", source: "x", host: "https://twitter.com/**", param: "url" },
    ];
    for (const { host } of networks) {
      await page.context().route(host, (route) => route.fulfill({ body: "share page" }));
    }

    let linkedinLink = "";
    for (const { name, source, param } of networks) {
      await test.step(`${name} shares the link tagged source=${source}`, async () => {
        const popup = page.context().waitForEvent("page");
        await page.getByRole("button", { name, exact: true }).click();
        const sharePage = await popup;
        await sharePage.waitForURL((url) => url.protocol === "https:");
        const shared = new URL(sharePage.url()).searchParams.get(param) ?? "";
        expect(shared).toContain(`/s/${postId}?source=${source}`);
        if (source === "linkedin") linkedinLink = shared;
        await sharePage.close();
      });
    }

    await test.step("a response through the LinkedIn link is stored under the post, with its network", async () => {
      const visitor = await page.context().newPage();
      // The page's own host, whatever public domain the link was built with.
      const { pathname, search } = new URL(linkedinLink);
      await visitor.goto(`${pathname}${search}`);
      await answer(visitor, DISTRIBUTION_QUESTION, "Saw it on LinkedIn");
      await expectEndingCard(visitor, SEEDED_ENDING_HEADLINE);
      await expect
        .poll(async () => {
          const response = await prisma.response.findFirst({
            where: { surveyId, distributionId: postId, finished: true },
            select: { meta: true },
          });
          return (response?.meta as { source?: string } | null)?.source;
        })
        .toBe("linkedin");
      // The open carries the network too (ENG-8353), so the post's opens split like its responses.
      await expect
        .poll(async () => {
          const display = await prisma.display.findFirst({
            where: { surveyId, distributionId: postId },
            select: { source: true },
          });
          return display?.source;
        })
        .toBe("linkedin");
      await visitor.close();
    });

    await test.step("its page counts the open and the response, under LinkedIn", async () => {
      await page.reload();
      const numbers = page.getByRole("region", { name: "Numbers" });
      await expect(numbers.getByText("Completion rate", { exact: true }).first()).toBeVisible();
      // The completion rate card comes before the rate chart, whose axis also reads 100%.
      await expect(numbers.getByText("100%", { exact: true }).first()).toBeVisible();
      const linkedin = numbers.getByRole("row").filter({ hasText: "LinkedIn" });
      await expect(linkedin.getByRole("cell")).toHaveText(["LinkedIn", "1", "1"]);
      const untagged = numbers.getByRole("row").filter({ hasText: "No network" });
      await expect(untagged.getByRole("cell")).toHaveText(["No network", "0", "0"]);
    });

    await test.step("the list gives the post all of the survey's responses", async () => {
      await openDistributionsTab(page, workspaceId, surveyId);
      // Name, Type, Status, Opens, Responses, then "% of responses".
      const share = (name: string) => tableRow(page, DISTRIBUTIONS_TABLE, name).getByRole("cell").nth(5);
      await expect(share("Social post")).toHaveText("100%");
      await expect(share("Survey link")).toHaveText("0%");
    });
  });

  test("embeds: each one's code carries its own link, which takes responses only while it is live", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId } = await seedDistributionsSurvey(users);
    await user.login();

    const addEmbed = async (type: "Website embed" | "Email embed") => {
      await openDistributionsTab(page, workspaceId, surveyId);
      await page.getByRole("button", { name: "New distribution" }).click();
      await page.getByRole("menuitem", { name: type }).click();
      await expect(page).toHaveURL(/\/distributions\/[^/]+\/edit$/);
      return /\/distributions\/([^/]+)\/edit$/.exec(page.url())?.[1] ?? "";
    };

    const websiteEmbedId = await addEmbed("Website embed");
    const embedSrc = `/s/${websiteEmbedId}?embed=true`;

    await test.step("a Website embed's code embeds its own link, and it offers no invites", async () => {
      await expect(page.locator("code")).toContainText(embedSrc);
      await expect(page.getByRole("radio", { name: /Only people with an invite/ })).toHaveCount(0);
      await page.getByRole("button", { name: "Publish" }).click();
      await expect(page.getByText("Distribution published")).toBeVisible();
    });

    const visitor = await page.context().newPage();

    await test.step("a response through the embed is stored under it", async () => {
      await visitor.goto(embedSrc);
      await answer(visitor, DISTRIBUTION_QUESTION, "Through the website embed");
      await expectEndingCard(visitor, SEEDED_ENDING_HEADLINE);
      await expect
        .poll(() =>
          prisma.response.count({ where: { surveyId, distributionId: websiteEmbedId, finished: true } })
        )
        .toBe(1);
    });

    await test.step("a paused embed's link shows the paused screen", async () => {
      await prisma.distribution.update({ where: { id: websiteEmbedId }, data: { status: "paused" } });
      await visitor.goto(embedSrc);
      await expect(visitor.getByText("This survey is temporarily paused.")).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
    });
    await visitor.close();

    await test.step("an Email embed's code links each answer to its own link, outside preview", async () => {
      const emailEmbedId = await addEmbed("Email embed");
      const code = page.locator("code");
      await expect(code).toContainText(`/s/${emailEmbedId}`);
      await expect(code).not.toContainText("preview=true");
      await expect(page.getByRole("button", { name: "Send preview" })).toBeVisible();
    });
  });
});
