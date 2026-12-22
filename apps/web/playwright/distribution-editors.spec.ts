import { expect } from "@playwright/test";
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
 * Making each kind of distribution from the Distributions tab's New distribution menu, and answering
 * through it. The Link editor (ENG-8349) gets one walk through: what it saves is unit-tested in
 * `link-editor-form.test.ts` and `use-draft-autosave.test.ts`. QR codes and Social posts (ENG-8351) get one
 * walk each: which cards their editors show is unit-tested in `editor-layout.test.ts` and the share URLs in
 * `social-share.test.ts`. The embeds (ENG-8352) get one walk: their code is unit-tested in
 * `website-embed.test.ts` and `email-embed-html.link.test.ts`.
 */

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
      await expect(visitor.getByText("This survey opens soon.")).toBeVisible({ timeout: CARD_TIMEOUT });
      await visitor.close();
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

    await test.step("on a live Link, edits wait for Save changes and leaving asks first", async () => {
      await page.getByRole("radio", { name: /Only people with an invite/ }).click();
      await expect(page.getByRole("dialog")).toContainText("Change who may answer?");
      await page.getByRole("button", { name: "Change", exact: true }).click();
      expect((await stored()).access).toBe("anyone");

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
      await expect(visitor.getByText("This survey opens soon.")).toBeVisible({ timeout: CARD_TIMEOUT });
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
