import { z } from "zod";
import { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from "zod-openapi";
import { ZSurveyWithoutQuestionType } from "@formbricks/database/zod/surveys";
import { ZGetSurveysFilter, ZSurveyInput } from "@/modules/api/v2/management/surveys/types/surveys";

export const getSurveysEndpoint: ZodOpenApiOperationObject = {
  operationId: "getSurveys",
  summary: "Get surveys",
  description: "Gets surveys from the database.",
  requestParams: {
    query: ZGetSurveysFilter,
  },
  tags: ["Management API - Surveys"],
  responses: {
    "200": {
      description: "Surveys retrieved successfully.",
      content: {
        "application/json": {
          schema: z.array(ZSurveyWithoutQuestionType),
        },
      },
    },
  },
};

export const createSurveyEndpoint: ZodOpenApiOperationObject = {
  operationId: "createSurvey",
  summary: "Create a survey",
  description: "Creates a survey in the database.",
  tags: ["Management API - Surveys"],
  requestBody: {
    required: true,
    description: "The survey to create",
    content: {
      "application/json": {
        schema: ZSurveyInput,
      },
    },
  },
  responses: {
    "201": {
      description: "Survey created successfully.",
      content: {
        "application/json": {
          schema: ZSurveyWithoutQuestionType,
        },
      },
    },
  },
};

// The contact-links paths belong to the EE contacts feature and are assembled in
// `modules/ee/contacts/api/v2/management/surveys/**/lib/openapi.ts`.
export const surveyPaths: ZodOpenApiPathsObject = {
  // "/management/surveys": {
  //   get: getSurveysEndpoint,
  //   post: createSurveyEndpoint,
  // },
  // "/management/surveys/{id}": {
  //   get: getSurveyEndpoint,
  //   put: updateSurveyEndpoint,
  //   delete: deleteSurveyEndpoint,
  // },
};
