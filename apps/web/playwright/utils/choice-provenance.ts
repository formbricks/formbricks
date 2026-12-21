import { type Page, expect } from "@playwright/test";
import { ZClientResponseUpdateInput } from "@formbricks/types/responses";
import { ZSurveyElement } from "@formbricks/types/surveys/elements";
import type { UsersFixture } from "../fixtures/users";
import { seedPublishedSurvey } from "./seed";

/** Exercises the shipped renderer and its real client routes, rather than supplying IDs to the queue. */
export const runChoiceProvenanceJourney = async (page: Page, users: UsersFixture): Promise<void> => {
  const user = await users.create({ skipSurveySeed: true });
  if (!user.workspaceId) throw new Error("Missing fixture workspace");
  const choices = [
    { id: "blue", label: { default: "Blue" } },
    { id: "red", label: { default: "Red" } },
    { id: "other", label: { default: "Other" } },
  ];
  const elements = [
    {
      id: "single",
      type: "multipleChoiceSingle",
      required: true,
      headline: { default: "Pick one color" },
      choices,
      otherOptionPlaceholder: { default: "Write single answer" },
    },
    {
      id: "multi",
      type: "multipleChoiceMulti",
      required: true,
      headline: { default: "Pick several colors" },
      choices,
      otherOptionPlaceholder: { default: "Write multi answer" },
    },
    {
      id: "rank",
      type: "ranking",
      required: true,
      headline: { default: "Rank colors" },
      choices,
      otherOptionPlaceholder: { default: "Write ranking answer" },
    },
  ].map((element) => ZSurveyElement.parse(element));
  const survey = await seedPublishedSurvey({
    userId: user.id,
    workspaceId: user.workspaceId,
    elements: "openText",
    data: {
      blocks: elements.map((element, index) => ({
        id: `choiceBlock${index}`,
        name: element.id,
        elements: [element],
      })),
    },
  });
  const isResponseSave = (url: URL) => /\/client\/[^/]+\/responses(?:\/[^/]+)?$/.test(url.pathname);
  const submitted: ReturnType<typeof ZClientResponseUpdateInput.parse>[] = [];
  page.on("request", (request) => {
    if (["POST", "PUT"].includes(request.method()) && isResponseSave(new URL(request.url()))) {
      submitted.push(ZClientResponseUpdateInput.parse(request.postDataJSON()));
    }
  });
  // ENG-8240: a reload while a save is still in flight leaves it in IndexedDB, and the offline queue
  // sends it again after the reload. Hold the first multi save until the reload so every run takes
  // that path, instead of only the runs where the reload happens to beat the response.
  const firstMultiSave = Promise.withResolvers<void>();
  const firstReload = Promise.withResolvers<void>();
  const redSubmitted = Promise.withResolvers<void>();
  let heldFirstMultiSave = false;
  await page.route(isResponseSave, async (route) => {
    const request = route.request();
    const body =
      request.method() === "PUT"
        ? (request.postDataJSON() as { data?: Record<string, unknown> } | null)
        : null;
    if (!heldFirstMultiSave && body?.data?.multi) {
      heldFirstMultiSave = true;
      firstMultiSave.resolve();
      await firstReload.promise;
      // The reload has cancelled this request. Playwright ignores the browser's refusal to continue a
      // cancelled request, so any error that still reaches here is a real interception failure.
    } else if (body?.data?.multi) {
      // ENG-8330: let the replay finish only after the respondent has saved a newer answer.
      // Its cleanup must leave that progress available to the legacy fixture.
      await redSubmitted.promise;
    }
    await route.continue();
  });
  const choose = async (role: "radio" | "checkbox", name: string) => {
    const input = page.getByRole(role, { name, exact: true });
    await page.locator("label").filter({ has: input }).click();
    await expect(input).toBeChecked();
  };
  const next = (index: number) =>
    page
      .getByTestId(`questionCard-${index}`)
      .getByRole("button", { name: /^(Next|Finish|Submit)$/ })
      .click();

  await page.goto(`/s/${survey.id}?offlineSupport=true`);
  await choose("radio", "Other");
  await page.getByPlaceholder("Write single answer").fill("Blue");
  await next(0);
  await choose("checkbox", "Blue");
  await choose("checkbox", "Other");
  await page.getByPlaceholder("Write multi answer").fill("Blue");
  await next(1);
  await expect(page.getByRole("button", { name: "Add Blue to ranking", exact: true })).toBeVisible();
  // A reload exercises IndexedDB → renderer restoration before another interaction changes the answer.
  await firstMultiSave.promise;
  await page.reload();
  firstReload.resolve();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await choose("checkbox", "Red");
  await next(1);
  await expect(page.getByRole("button", { name: "Add Blue to ranking", exact: true })).toBeVisible();

  const redSaved = page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "PUT" &&
      isResponseSave(new URL(response.url())) &&
      ZClientResponseUpdateInput.parse(request.postDataJSON()).choiceIds?.multi?.includes("red") === true
    );
  });
  redSubmitted.resolve();
  expect((await redSaved).ok()).toBe(true);

  // Fixture from a legacy bundle: labels and position were saved, but no collected identity.
  // Resume that older format, then add an actual Other answer without promoting the inferred Blue.
  await page.evaluate(async (surveyId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("formbricks-offline");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("surveyProgress", "readwrite");
        const store = tx.objectStore("surveyProgress");
        const request = store.get(surveyId);
        request.onsuccess = () => {
          const entry = request.result;
          if (!entry?.choiceIds?.multi?.includes("red")) {
            reject(new Error("Expected saved progress with Red after offline replay"));
            tx.abort();
            return;
          }
          entry.blockId = entry.history.pop();
          entry.responseData.multi = ["Blue"];
          delete entry.choiceIds;
          entry.surveyStateSnapshot.responseAcc.data.multi = ["Blue"];
          delete entry.surveyStateSnapshot.responseAcc.choiceIds;
          store.put(entry);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error("Legacy progress fixture could not be written"));
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, survey.id);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Blue", exact: true })).toBeChecked();
  await choose("checkbox", "Other");
  await page.getByPlaceholder("Write multi answer").fill("Blue");
  await next(1);
  await page.getByRole("button", { name: "Add Blue to ranking", exact: true }).click();
  await page.getByRole("button", { name: "Add Other to ranking", exact: true }).click();
  await page.getByPlaceholder("Write ranking answer").fill("Blue");
  await page.getByRole("button", { name: "Move Other up", exact: true }).click();
  await next(2);
  await expect(page.getByText("Thanks!", { exact: true })).toBeVisible();

  await expect
    .poll(() => submitted.find((entry) => entry.data?.single)?.choiceIds)
    .toEqual({ single: ["other"] });
  expect(submitted.find((entry) => entry.data?.multi)).toMatchObject({
    data: { multi: ["Blue", "Blue"] },
    choiceIds: { multi: ["blue", "other"] },
  });
  const isFirstMultiSave = (entry: (typeof submitted)[number]) =>
    JSON.stringify(entry.choiceIds) === JSON.stringify({ multi: ["blue", "other"] });
  // The held save and its replay after the reload: proof this run took the replay path.
  expect(heldFirstMultiSave).toBe(true);
  expect(submitted.filter(isFirstMultiSave).length).toBeGreaterThanOrEqual(2);
  // The offline queue delivers at least once, so a save can repeat (see the held save above). Collapse
  // repeats of the same identities, then require each answer in the order it was given: Blue and
  // Other, then Red added, then the legacy resume. Losing Red's identity, or a stale save arriving
  // after a newer one, still fails here.
  const multiChoiceIds = submitted
    .filter((entry) => entry.data?.multi)
    .map((entry) => entry.choiceIds?.multi)
    .filter((ids, index, all) => index === 0 || JSON.stringify(ids) !== JSON.stringify(all[index - 1]));
  expect(multiChoiceIds).toEqual([
    ["blue", "other"],
    ["blue", "red", "other"],
    [null, "other"],
  ]);
  expect(submitted.find((entry) => entry.data?.rank)).toMatchObject({
    data: { rank: ["Blue", "Blue"] },
    choiceIds: { rank: ["other", "blue"] },
  });
};
