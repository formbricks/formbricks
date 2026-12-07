import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import { type Prisma } from "@formbricks/database/prisma";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { type TConditionGroup } from "@formbricks/types/surveys/logic";
import { i18nValue } from "@/playwright/utils/kitchen-sink";
import { seedPublishedSurvey } from "@/playwright/utils/seed";

/**
 * A published link survey whose block logic computes two fields while it is answered, for a spec
 * that checks what a respondent's run stores — the editor that builds such logic has its own test.
 *
 * Answered as the spec does (any name, "Option 1", both features, 4 stars) the rules run:
 *
 * 1. Name submitted → score = 1, secret = "This ", and the next question becomes required.
 * 2. Plan is one of Option 1 / Option 2 → score + 1, secret + "is ".
 * 3. Both features and a submitted plan → score + 1, secret + "a secret ", and jump to block 5.
 * 4. Never shown: skipping it would add 100 to the score.
 * 5. Rating ≥ 3 and (secret contains "secret" or rating ≤ 1) → score × 2, secret + "message".
 *
 * So the response stores score 6 and secret "This is a secret message".
 */
export const LOGIC_SURVEY = {
  name: { headline: "What is your name?" },
  plan: { headline: "Which plan are you on?", options: ["Option 1", "Option 2"] },
  features: { headline: "Which features do you use?", options: ["Surveys", "Contacts"] },
  skipped: { headline: "This question is jumped over" },
  rating: { headline: "How would you rate us?" },
  ending: "Thanks for answering!",
  expected: { score: 6, secret: "This is a secret message" },
} as const;

const group = (connector: "and" | "or", conditions: TConditionGroup["conditions"]): TConditionGroup => ({
  id: createId(),
  connector,
  conditions,
});

const elementOperand = (elementId: string) => ({ type: "element" as const, value: elementId });
const variableOperand = (storageKey: string) => ({ type: "variable" as const, value: storageKey });

/** Creates the computed fields the logic reads and writes, as the editor's embedded-data card stores them. */
const seedComputedFields = async (
  workspaceId: string,
  surveyId: string,
  fields: { name: string; dataType: "number" | "string"; storageKey: string }[]
): Promise<void> => {
  for (const [order, field] of fields.entries()) {
    const embeddedData = await prisma.embeddedData.create({
      data: { name: field.name, source: "computed", dataType: field.dataType, workspaceId, surveyId },
      select: { id: true },
    });
    await prisma.surveyEmbeddedData.create({
      data: {
        workspaceId,
        surveyId,
        embeddedDataId: embeddedData.id,
        storageKey: field.storageKey,
        order,
      },
    });
  }
};

export const seedLogicSurvey = async (workspaceId: string, userId: string): Promise<{ surveyId: string }> => {
  const score = createId();
  const secret = createId();
  const ids = {
    name: createId(),
    plan: createId(),
    features: createId(),
    skipped: createId(),
    rating: createId(),
  };
  const planChoices = LOGIC_SURVEY.plan.options.map((label) => ({ id: createId(), label: i18nValue(label) }));
  const featureChoices = LOGIC_SURVEY.features.options.map((label) => ({
    id: createId(),
    label: i18nValue(label),
  }));
  const blockIds = Object.fromEntries(Object.keys(ids).map((key) => [key, createId()])) as Record<
    keyof typeof ids,
    string
  >;

  const addTo = (variableId: string, operator: string, value: number | string) => ({
    id: createId(),
    objective: "calculate" as const,
    variableId,
    operator,
    value: { type: "static" as const, value },
  });

  const blocks = [
    {
      id: blockIds.name,
      name: "Name",
      elements: [
        {
          id: ids.name,
          type: "openText",
          headline: i18nValue(LOGIC_SURVEY.name.headline),
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: group("and", [
            { id: createId(), leftOperand: elementOperand(ids.name), operator: "isSubmitted" },
          ]),
          actions: [
            addTo(score, "assign", 1),
            { id: createId(), objective: "requireAnswer", target: ids.plan },
            addTo(secret, "assign", "This "),
          ],
        },
      ],
    },
    {
      id: blockIds.plan,
      name: "Plan",
      elements: [
        {
          id: ids.plan,
          type: "multipleChoiceSingle",
          headline: i18nValue(LOGIC_SURVEY.plan.headline),
          required: false,
          choices: planChoices,
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: group("and", [
            {
              id: createId(),
              leftOperand: elementOperand(ids.plan),
              operator: "equalsOneOf",
              rightOperand: { type: "static", value: planChoices.map((choice) => choice.id) },
            },
          ]),
          actions: [addTo(score, "add", 1), addTo(secret, "concat", "is ")],
        },
      ],
    },
    {
      id: blockIds.features,
      name: "Features",
      elements: [
        {
          id: ids.features,
          type: "multipleChoiceMulti",
          headline: i18nValue(LOGIC_SURVEY.features.headline),
          required: false,
          choices: featureChoices,
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: group("and", [
            {
              id: createId(),
              leftOperand: elementOperand(ids.features),
              operator: "includesAllOf",
              rightOperand: { type: "static", value: featureChoices.map((choice) => choice.id) },
            },
            { id: createId(), leftOperand: elementOperand(ids.plan), operator: "isSubmitted" },
          ]),
          actions: [
            addTo(score, "add", 1),
            addTo(secret, "concat", "a secret "),
            { id: createId(), objective: "jumpToBlock", target: blockIds.rating },
          ],
        },
      ],
    },
    {
      id: blockIds.skipped,
      name: "Skipped",
      elements: [
        {
          id: ids.skipped,
          type: "openText",
          headline: i18nValue(LOGIC_SURVEY.skipped.headline),
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: group("and", [
            { id: createId(), leftOperand: elementOperand(ids.skipped), operator: "isSkipped" },
          ]),
          actions: [addTo(score, "add", 100)],
        },
      ],
    },
    {
      id: blockIds.rating,
      name: "Rating",
      elements: [
        {
          id: ids.rating,
          type: "rating",
          headline: i18nValue(LOGIC_SURVEY.rating.headline),
          required: false,
          scale: "star",
          range: 5,
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: group("and", [
            {
              id: createId(),
              leftOperand: elementOperand(ids.rating),
              operator: "isGreaterThanOrEqual",
              rightOperand: { type: "static", value: 3 },
            },
            group("or", [
              {
                id: createId(),
                leftOperand: variableOperand(secret),
                operator: "contains",
                rightOperand: { type: "static", value: "secret" },
              },
              {
                id: createId(),
                leftOperand: elementOperand(ids.rating),
                operator: "isLessThanOrEqual",
                rightOperand: { type: "static", value: 1 },
              },
            ]),
          ]),
          actions: [addTo(score, "multiply", 2), addTo(secret, "concat", "message")],
        },
      ],
    },
  ] as unknown as TSurveyBlock[];

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId,
    name: "Logic survey",
    elements: "none",
    data: {
      blocks: blocks as unknown as Prisma.InputJsonValue[],
      endings: [
        { id: createId(), type: "endScreen", headline: i18nValue(LOGIC_SURVEY.ending) },
      ] as unknown as Prisma.InputJsonValue[],
    },
  });

  await seedComputedFields(workspaceId, survey.id, [
    { name: "score", dataType: "number", storageKey: score },
    { name: "secret", dataType: "string", storageKey: secret },
  ]);

  return { surveyId: survey.id };
};
