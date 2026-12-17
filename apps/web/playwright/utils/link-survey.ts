import { createId } from "@paralleldrive/cuid2";
import { type APIRequestContext, type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type UsersFixture } from "../fixtures/users";
import { i18nValue } from "./kitchen-sink";
import { type TLegacyQuestions, seedPublishedSurvey } from "./seed";

/**
 * Shared by the respondent specs (`link-survey-gates.spec.ts`, `link-survey-responses.spec.ts`): an anonymous
 * respondent answering a seeded link survey, and the stored response read back out of the database.
 */

export const CARD_TIMEOUT = 15_000;
/** The first submit of a run waits on a cold ingest route; the ending only shows once it has answered. */
export const SUBMIT_TIMEOUT = 60_000;
export const DB_TIMEOUT = 20_000;

export const OPEN_TEXT_PLACEHOLDER = "Type your answer here...";

/** One optional open text question in the legacy shape `seedPublishedSurvey` takes. */
export const openTextQuestion = (headline: string) => ({
  id: createId(),
  type: "openText",
  headline: i18nValue(headline),
  placeholder: i18nValue(OPEN_TEXT_PLACEHOLDER),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

export type TOpenTextQuestion = ReturnType<typeof openTextQuestion>;

/** A fresh user with an empty workspace, to own the survey a test seeds. */
export const createSurveyOwner = async (users: UsersFixture) => {
  const user = await users.create({ skipSurveySeed: true });
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  return { user, workspaceId: user.workspaceId };
};

/** One known question so a journey can assert the stored answer by element id. */
export const seedOpenTextSurvey = async (
  users: UsersFixture,
  headline: string,
  status: "draft" | "inProgress" = "inProgress"
) => {
  const { user, workspaceId } = await createSurveyOwner(users);
  const question = openTextQuestion(headline);
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId: user.id,
    status,
    elements: [question] as unknown as TLegacyQuestions,
  });
  return { user, workspaceId, surveyId, question };
};

/**
 * The current card's Next/Finish control. The stacked card layout keeps the peeking cards mounted, each
 * with its own nav button, and only the active one is focusable (`survey-page-title.spec.ts`).
 */
export const advanceButton = (page: Page, name: string | RegExp = /^(Next|Finish)$/): Locator =>
  page.getByRole("button", { name }).and(page.locator('[tabindex="0"]'));

/** The answer box of an open text question, named by its headline in the default language. */
export const answerBox = (page: Page, question: TOpenTextQuestion): Locator =>
  page.getByRole("textbox", { name: question.headline.default });

export const answer = async (page: Page, question: TOpenTextQuestion, value: string) => {
  const box = answerBox(page, question);
  await expect(box).toBeVisible({ timeout: CARD_TIMEOUT });
  await box.fill(value);
  await advanceButton(page).click();
};

export const expectEndingCard = (page: Page, headline: string) =>
  expect(page.getByText(headline)).toBeVisible({ timeout: SUBMIT_TIMEOUT });

export type TStoredResponse = {
  contactId: string | null;
  data: Record<string, unknown>;
  finished: boolean;
  language: string | null;
  singleUseId: string | null;
};

/**
 * Polls the survey's stored responses until `pick` finds and shapes the one the test is after. The row is
 * written after the browser's POST/PUT resolves, so the test polls rather than races it.
 */
export const pollStoredResponses = <T>(
  surveyId: string,
  pick: (responses: TStoredResponse[]) => T | null,
  message: string
) =>
  expect.poll(
    async () => {
      const responses = await prisma.response.findMany({
        where: { surveyId },
        orderBy: { createdAt: "desc" },
        select: { contactId: true, data: true, finished: true, language: true, singleUseId: true },
      });
      return pick(
        responses.map((response) => ({ ...response, data: response.data as Record<string, unknown> }))
      );
    },
    { timeout: DB_TIMEOUT, message }
  );

/** {@link pollStoredResponses} for a survey that holds a single response. */
export const pollStoredResponse = <T>(
  surveyId: string,
  pick: (response: TStoredResponse) => T,
  message: string
) => pollStoredResponses(surveyId, ([latest]) => (latest ? pick(latest) : null), message);

export const countResponses = (surveyId: string) => prisma.response.count({ where: { surveyId } });

/**
 * Posts a finished response straight to the client API the survey bundle posts to, as a script would
 * once the page stops showing the survey. Returns the HTTP status.
 */
export const postResponseDirectly = async (
  request: APIRequestContext,
  { workspaceId, surveyId, data }: { workspaceId: string; surveyId: string; data: Record<string, string> }
): Promise<number> => {
  const response = await request.post(`/api/v2/client/${workspaceId}/responses`, {
    data: { surveyId, finished: true, data },
  });
  return response.status();
};
