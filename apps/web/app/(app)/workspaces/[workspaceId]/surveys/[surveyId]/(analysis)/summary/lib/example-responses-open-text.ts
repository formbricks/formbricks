import "server-only";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { AI_DEFAULT_TIMEOUT_MS } from "@formbricks/types/ai-timeout";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { loggableAIError } from "@/lib/ai/loggable-error";
import { generateOrganizationAIObject } from "@/lib/ai/service";
import { getAITimeoutMs } from "@/lib/ai/timeout";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { AI_TRACING_FEATURE } from "@/lib/posthog/ai-tracing-feature";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_ELEMENT_TYPES,
  type TExampleRespondentProfile,
  type TExampleResponsePlanRow,
  type TExampleSentiment,
  type TExampleVerbosity,
  collectSurveyElements,
  hashString,
  isElementSupportedForGeneration,
  labelsForChoices,
  matrixLabels,
  plainHeadline,
  plainSubheader,
  stripHtml,
} from "./example-responses-shared";

// Open-text answers for example responses: chunked LLM calls with bounded concurrency, plus fallback text.
const OPEN_TEXT_AI_TIMEOUT_MS = AI_DEFAULT_TIMEOUT_MS;
const OPEN_TEXT_AI_MAX_OUTPUT_TOKENS = 4096;
const OPEN_TEXT_AI_MAX_REQUESTED_ANSWERS_PER_CHUNK = 20;
// At most this many open-text chunk LLM calls run at once, so wall time stays bounded
// without multiplying provider load by the chunk count.
const OPEN_TEXT_AI_MAX_CONCURRENT_CHUNKS = 3;

type TOpenTextAIAnswer = {
  elementId: string;
  answer: string;
};

type TOpenTextAIResponse = {
  rowId: string;
  answers: TOpenTextAIAnswer[];
};

type TOpenTextAIResult = {
  responses: TOpenTextAIResponse[];
};

const chunkOpenTextRows = (rows: TExampleResponsePlanRow[]): TExampleResponsePlanRow[][] => {
  const chunks: TExampleResponsePlanRow[][] = [];
  let currentChunk: TExampleResponsePlanRow[] = [];
  let currentRequestedAnswerCount = 0;

  for (const row of rows) {
    const rowRequestedAnswerCount = row.openTextElementIds.length;
    const wouldExceedChunk =
      currentChunk.length > 0 &&
      currentRequestedAnswerCount + rowRequestedAnswerCount > OPEN_TEXT_AI_MAX_REQUESTED_ANSWERS_PER_CHUNK;

    if (wouldExceedChunk) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentRequestedAnswerCount = 0;
    }

    currentChunk.push(row);
    currentRequestedAnswerCount += rowRequestedAnswerCount;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
};

export const buildOpenTextResponsesSchema = (): z.ZodType =>
  z.object({
    responses: z
      .array(
        z.object({
          rowId: z.string().min(1),
          answers: z
            .array(
              z.object({
                elementId: z.string().min(1),
                answer: z.string().min(1),
              })
            )
            .default([]),
        })
      )
      .default([]),
  });

const elementContextForPrompt = (element: TSurveyElement): Record<string, unknown> => {
  const subheader = plainSubheader(element);
  const base: Record<string, unknown> = {
    id: element.id,
    type: element.type,
    headline: plainHeadline(element),
    subheader: subheader || undefined,
    required: element.required,
  };

  if (
    element.type === TSurveyElementTypeEnum.MultipleChoiceSingle ||
    element.type === TSurveyElementTypeEnum.MultipleChoiceMulti ||
    element.type === TSurveyElementTypeEnum.Ranking
  ) {
    base.choices = labelsForChoices(element);
  }
  if (element.type === TSurveyElementTypeEnum.Rating || element.type === TSurveyElementTypeEnum.CES) {
    base.scale = element.scale;
    base.range = element.range;
  }
  if (element.type === TSurveyElementTypeEnum.CSAT) {
    base.scale = element.scale;
    base.range = element.range;
  }
  if (element.type === TSurveyElementTypeEnum.Matrix) {
    base.rows = matrixLabels(element).rows;
    base.columns = matrixLabels(element).columns;
  }

  return base;
};

const buildPlannedAnswerContext = (row: TExampleResponsePlanRow, elementsById: Map<string, TSurveyElement>) =>
  Object.entries(row.data).map(([elementId, answer]) => {
    const element = elementsById.get(elementId);
    return {
      elementId,
      question: plainHeadline(element),
      type: element?.type,
      answer,
    };
  });

const buildOpenTextLlmContext = (survey: TSurvey, rows: TExampleResponsePlanRow[]) => {
  const openTextElementIds = new Set(rows.flatMap((row) => row.openTextElementIds));
  const supportedElements = collectSurveyElements(survey).filter(
    (element) => SUPPORTED_ELEMENT_TYPES.has(element.type) && isElementSupportedForGeneration(element)
  );
  const elementsById = new Map(supportedElements.map((element) => [element.id, element]));
  const openTextElements = supportedElements
    .filter((element) => openTextElementIds.has(element.id))
    .map(elementContextForPrompt);

  return {
    surveyTitle: survey.name,
    surveyDescription: survey.welcomeCard?.headline
      ? stripHtml(getLocalizedValue(survey.welcomeCard.headline, DEFAULT_LANGUAGE))
      : undefined,
    surveyElements: supportedElements.map(elementContextForPrompt),
    openTextElements,
    rows: rows.map((row) => ({
      rowId: row.rowId,
      profile: row.profile,
      requestedOpenTextAnswers: row.openTextElementIds.map((elementId) => {
        const element = elementsById.get(elementId);
        const subheader = plainSubheader(element);
        return {
          elementId,
          question: plainHeadline(element),
          subheader: subheader || undefined,
        };
      }),
      plannedAnswers: buildPlannedAnswerContext(row, elementsById),
      finished: row.finished,
    })),
  };
};

const SYSTEM_PROMPT = `You are simulating real survey respondents. For each row, write a short, on-topic answer to each requested open-text question.

Hard requirements:
- Output one object per rowId provided.
- For every elementId listed in that row's requestedOpenTextAnswers, return a non-empty string answer. Never omit a requested elementId. Never invent new elementIds.
- Each answer must directly address that specific question's headline (e.g. a "what is holding you back" question needs a reason or hesitation; a "primary reason for visiting" question needs a motive).
- Match the language of the question headline.

Style:
- Write like a different real person on each row. Vary sentence length and openings.
- Use the row's profile (sentiment, verbosity, polish) to shape tone, but stay on the survey's actual topic — do not paste the profile's priorities into the answer if they don't fit the question.
- Two answers within the same row must not be byte-identical and should not share the same opening clause.
- Sound human: contractions are fine, the occasional lowercase start is fine, no corporate buzzwords.

Example output shape:
{ "responses": [
  { "rowId": "row_0", "answers": [
    { "elementId": "<elementId1>", "answer": "..." },
    { "elementId": "<elementId2>", "answer": "..." }
  ] },
  ...
] }`;

const ensureTrailingPunctuation = (value: string): string =>
  /[.!?]$/.test(value.trim()) ? value.trim() : `${value.trim()}.`;

const lowercaseFirst = (value: string): string => value.charAt(0).toLowerCase() + value.slice(1);

const uppercaseFirst = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

const applyFallbackStyle = (answer: string, profile: TExampleRespondentProfile): string => {
  const trimmed = ensureTrailingPunctuation(answer);

  if (profile.polish === "rough") {
    return lowercaseFirst(trimmed);
  }

  if (profile.polish === "casual" && profile.verbosity === "brief") {
    return lowercaseFirst(trimmed);
  }

  return uppercaseFirst(trimmed);
};

const FALLBACK_ANSWERS_BY_SENTIMENT_VERBOSITY: Record<
  TExampleSentiment,
  Record<TExampleVerbosity, string[]>
> = {
  promoter: {
    brief: ["Loved it.", "All good here.", "Honestly a yes.", "No complaints."],
    normal: [
      "Pretty close to what I was hoping for.",
      "Glad I came across this today.",
      "Lining up with what I had in mind.",
      "Hits the spot for me right now.",
    ],
    detailed: [
      "Genuinely happy with how this is going. Nothing major I would change today.",
      "This is one of the better ones I have come across — would happily come back.",
      "Felt easy and straightforward, which is what I was after.",
      "Met my expectations and then some, no real reservations.",
    ],
  },
  positive: {
    brief: ["Looks good.", "Pretty solid.", "Working so far.", "Glad I checked."],
    normal: [
      "Mostly what I was looking for, with a couple of small things.",
      "Liking it so far, just want to see a bit more.",
      "Generally fits, I just need a moment to decide.",
      "Seems promising, leaning yes.",
    ],
    detailed: [
      "Overall a good experience — it covers most of what I was after, even if a couple of small things could be smoother.",
      "Feels close to what I need. A few minor questions left, but nothing that would stop me.",
      "Mostly positive impression; I would just want a bit more clarity on one or two details.",
      "Largely lines up with what I was hoping for, with a couple of small caveats I am working through.",
    ],
  },
  neutral: {
    brief: ["It's fine.", "Hard to say yet.", "Need more info.", "Open to it."],
    normal: [
      "Comparing a few options before I decide.",
      "Mostly seems fine, a couple of things on my mind.",
      "Open to it, just thinking it through.",
      "Probably need a bit more time before I commit.",
    ],
    detailed: [
      "Honestly still weighing this up — some parts work for me, others I want to think about more.",
      "On the fence right now. Not negative on it, just not ready to commit either.",
      "Reasonable so far, but I want to compare against a couple of alternatives before deciding.",
      "Mixed feeling at the moment. Nothing wrong exactly, just nothing that pushes me one way or the other.",
    ],
  },
  skeptical: {
    brief: ["Not sure.", "Hesitant.", "Some concerns.", "Probably not today."],
    normal: [
      "A few things make me hesitant before going further.",
      "Not quite convinced yet, leaning cautious.",
      "I have some concerns I would want answered first.",
      "Want to do a bit more digging before I move on it.",
    ],
    detailed: [
      "Honestly, there are a couple of things that give me pause. I would not say no, but I am not ready to commit either.",
      "Some parts work for me and others raise questions. Probably going to hold off for now.",
      "I want to like this, but a few rough edges make me want to wait and see.",
      "Mostly hesitant. Nothing dealbreaking, just enough small things that I am not moving forward today.",
    ],
  },
  detractor: {
    brief: ["Not for me.", "Doesn't fit.", "Probably no.", "Missing the mark."],
    normal: [
      "Doesn't quite fit what I am looking for right now.",
      "Not feeling like it lines up with what I need.",
      "Leaning no — not seeing enough of a reason yet.",
      "Not really speaking to what I am here for today.",
    ],
    detailed: [
      "Honestly this doesn't quite land for me. A few things felt off and I am not getting the value I was hoping for.",
      "Not really seeing the fit. The experience didn't match what I was expecting and I would probably look elsewhere.",
      "I came in optimistic but a few specific things made me reconsider. Probably not the right thing for me today.",
      "Not connecting with this one. The pieces I cared about most didn't quite show up the way I needed them to.",
    ],
  },
};

const buildFallbackOpenTextAnswer = (
  profile: TExampleRespondentProfile,
  element: TSurveyElement | undefined,
  variantOffset = 0
): string => {
  const headline = plainHeadline(element).toLowerCase();
  const variant = (hashString(`${profile.persona}-${headline}`) + variantOffset) % 4;

  // For surveys that match these product-feedback patterns, surface a
  // priorities-tinted answer. Otherwise fall through to the survey-agnostic
  // sentiment+verbosity bank so e.g. a purchase-intent survey doesn't get
  // "team adoption" answers.
  if (headline.includes("who") || headline.includes("people") || headline.includes("benefit from")) {
    const answers = [
      `Teams like ${profile.persona}s, especially when ${profile.priorities[0]} matters.`,
      `Best fit is probably ${profile.persona}s who care about ${profile.priorities[0]}.`,
      `${profile.persona}s would get the most out of it.`,
      `Mostly ${profile.persona}s with a lot of pressure around ${profile.priorities[0]}.`,
    ];
    return applyFallbackStyle(answers[variant], profile);
  }

  if (headline.includes("benefit")) {
    const answers = [
      `Better ${profile.priorities[0]} without much extra setup.`,
      `It saves time around ${profile.priorities[0]}, which is what I notice first.`,
      `Clearer ${profile.priorities[0]} for the team.`,
      `${profile.priorities[0]} feels easier to stay on top of now.`,
    ];
    return applyFallbackStyle(
      profile.verbosity === "brief" ? answers[variant].split(",")[0] : answers[variant],
      profile
    );
  }

  if (headline.includes("improve") || headline.includes("better")) {
    const secondaryPriority = profile.priorities[1] ?? profile.priorities[0];
    const answers = [
      `Make ${secondaryPriority} easier to configure.`,
      `A bit more guidance around ${secondaryPriority} would help.`,
      `Tighten up ${secondaryPriority}; that is where I still slow down.`,
      `${secondaryPriority} could be clearer for first-time users.`,
    ];
    return applyFallbackStyle(answers[variant], profile);
  }

  const answers = FALLBACK_ANSWERS_BY_SENTIMENT_VERBOSITY[profile.sentiment][profile.verbosity];
  return applyFallbackStyle(answers[variant], profile);
};

export const fillOpenTextAnswers = async (
  survey: TSurvey,
  organizationId: string,
  workspaceId: string,
  userId: string,
  traceId: string,
  planRows: TExampleResponsePlanRow[]
): Promise<TExampleResponsePlanRow[]> => {
  const rowsNeedingText = planRows.filter((row) => row.openTextElementIds.length > 0);
  if (rowsNeedingText.length === 0) return planRows;
  const elementsById = new Map(collectSurveyElements(survey).map((element) => [element.id, element]));

  const generateChunkAnswers = async (
    rowsChunk: TExampleResponsePlanRow[]
  ): Promise<TOpenTextAIResponse[]> => {
    try {
      const result = await generateOrganizationAIObject<TOpenTextAIResult>({
        organizationId,
        aiTracing: { distinctId: userId, feature: AI_TRACING_FEATURE.ExampleResponses, workspaceId, traceId },
        schema: buildOpenTextResponsesSchema() as z.ZodType<TOpenTextAIResult>,
        system: SYSTEM_PROMPT,
        prompt: `Write one short answer for each requestedOpenTextAnswers entry in every row below. Every requested elementId must map to a non-empty string in your output. Stay grounded in the actual question headline for each elementId.

Survey context (JSON):
${JSON.stringify(buildOpenTextLlmContext(survey, rowsChunk), null, 2)}`,
        temperature: 0,
        maxOutputTokens: OPEN_TEXT_AI_MAX_OUTPUT_TOKENS,
        timeout: getAITimeoutMs(OPEN_TEXT_AI_TIMEOUT_MS),
      });
      return result.object.responses;
    } catch (error) {
      // Name, frames and provider status only: the prompt carries the survey's questions.
      logger.error(
        { ...loggableAIError(error), organizationId },
        "Failed to generate open-text example responses with AI; using fallback answers"
      );
      return [];
    }
  };

  const chunkResponses = await mapWithConcurrency(
    chunkOpenTextRows(rowsNeedingText),
    OPEN_TEXT_AI_MAX_CONCURRENT_CHUNKS,
    generateChunkAnswers
  );

  const answersByRowId = new Map(
    chunkResponses
      .flat()
      .map((response) => [
        response.rowId,
        new Map(response.answers.map(({ elementId, answer }) => [elementId, answer])),
      ])
  );

  return planRows.map((row) => {
    if (row.openTextElementIds.length === 0) return row;

    const llmAnswers = answersByRowId.get(row.rowId);
    const openTextAnswers: Record<string, string> = {};
    for (const elementId of row.openTextElementIds) {
      openTextAnswers[elementId] =
        // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty generated answer falls back to the built one
        llmAnswers?.get(elementId) || buildFallbackOpenTextAnswer(row.profile, elementsById.get(elementId));
    }

    // Belt-and-suspenders: even with the prompt rules and varied fallbacks,
    // both the LLM and the fallback path can occasionally produce identical
    // strings across two open-text questions in the same row. Replace any
    // duplicate with a shifted fallback variant so a single response never
    // ships the same sentence twice.
    const seen = new Set<string>();
    for (const elementId of row.openTextElementIds) {
      let answer = openTextAnswers[elementId];
      let offset = 1;
      while (seen.has(answer) && offset <= 4) {
        answer = buildFallbackOpenTextAnswer(row.profile, elementsById.get(elementId), offset);
        offset += 1;
      }
      openTextAnswers[elementId] = answer;
      seen.add(answer);
    }

    return { ...row, data: { ...row.data, ...openTextAnswers } };
  });
};
