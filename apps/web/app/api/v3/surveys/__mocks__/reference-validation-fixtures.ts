import { ZV3CreateSurveyBody } from "../schemas";

export const validSurvey = ZV3CreateSurveyBody.parse({
  workspaceId: "clxx1234567890123456789012",
  name: "Product Feedback",
  hiddenFields: {
    enabled: true,
    fieldIds: ["account_id"],
  },
  variables: [
    {
      id: "clvar123456789012345678901",
      name: "score",
      type: "number",
      value: 0,
    },
  ],
  endings: [
    {
      id: "clend123456789012345678901",
      type: "endScreen",
      headline: { "en-US": "Thanks" },
    },
  ],
  blocks: [
    {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      logicFallback: "clend123456789012345678901",
      elements: [
        {
          id: "satisfaction",
          type: "openText",
          headline: { "en-US": "What should we improve?" },
          required: true,
        },
      ],
      logic: [
        {
          id: "cllog123456789012345678901",
          conditions: {
            id: "clgrp123456789012345678901",
            connector: "and",
            conditions: [
              {
                id: "clcon123456789012345678901",
                leftOperand: { type: "element", value: "satisfaction" },
                operator: "isSubmitted",
              },
            ],
          },
          actions: [
            {
              id: "clact123456789012345678901",
              objective: "calculate",
              variableId: "clvar123456789012345678901",
              operator: "add",
              value: { type: "static", value: 1 },
            },
          ],
        },
      ],
    },
  ],
});
export const twoBlockSurvey = (overrides: Record<string, unknown> = {}) =>
  ZV3CreateSurveyBody.parse({
    workspaceId: "clxx1234567890123456789012",
    name: "Ordered",
    hiddenFields: { enabled: true, fieldIds: ["account_id"] },
    variables: [],
    endings: [{ id: "clend12345678901234567890", type: "endScreen", headline: { "en-US": "Thanks" } }],
    blocks: [
      {
        id: "clbk1111111111111111111111",
        name: "First",
        elements: [{ id: "first_q", type: "openText", headline: { "en-US": "One" }, required: false }],
      },
      {
        id: "clbk2222222222222222222222",
        name: "Second",
        elements: [{ id: "second_q", type: "openText", headline: { "en-US": "Two" }, required: false }],
      },
    ],
    ...overrides,
  });

export const refInput = (survey: ReturnType<typeof twoBlockSurvey>) => ({
  blocks: survey.blocks,
  endings: survey.endings,
  hiddenFields: survey.hiddenFields,
  metadata: survey.metadata,
  variables: survey.variables,
  welcomeCard: survey.welcomeCard,
});
