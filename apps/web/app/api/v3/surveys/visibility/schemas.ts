import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { ZSurveyVisibility } from "@formbricks/types/surveys/types";
import { lengthBoundedArray } from "@/app/api/v3/lib/bounded-array";
import { zPostgresText } from "@/lib/utils/postgres-text";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";

export const ZV3SurveyCollaboratorType = z.enum(["team", "user"]);
export const ZV3SurveyCollaboratorPermission = z.enum(["read", "write"]);

/** One entry of the collaborators list a save sends. */
export const ZV3SurveyCollaboratorInput = z
  .object({
    type: ZV3SurveyCollaboratorType,
    id: ZId,
    permission: ZV3SurveyCollaboratorPermission,
  })
  .strict();

export type TV3SurveyCollaboratorInput = z.infer<typeof ZV3SurveyCollaboratorInput>;

/** `POST /api/v3/surveys/{surveyId}/visibility` body. Strict: any other key is a 400. */
export const ZV3SurveyVisibilityBody = z
  .object({
    visibility: ZSurveyVisibility,
    collaborators: lengthBoundedArray(ZV3SurveyCollaboratorInput, {
      max: MAX_SURVEY_COLLABORATORS,
    }).optional(),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict()
  .superRefine(({ collaborators, expectedVersion }, ctx) => {
    if (!collaborators) return;
    // The list replaces the stored one, so a caller has to say which one it was looking at.
    if (expectedVersion === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedVersion"],
        message: "Required with collaborators: send the version you read from GET visibility",
      });
    }
    const seen = new Set<string>();
    collaborators.forEach(({ type, id }, index) => {
      const key = `${type}:${id}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["collaborators", index, "id"],
          message: "Listed more than once",
        });
      }
      seen.add(key);
    });
  });

export type TV3SurveyVisibilityBody = z.infer<typeof ZV3SurveyVisibilityBody>;

export const V3_COLLABORATOR_CANDIDATES_DEFAULT_LIMIT = 50;
export const V3_COLLABORATOR_CANDIDATES_MAX_LIMIT = 100;

/** `GET /api/v3/surveys/{surveyId}/collaborator-candidates`. Strict: an unknown parameter is a 400. */
export const ZV3SurveyCollaboratorCandidatesQuery = z
  .object({
    "filter[name][contains]": zPostgresText()
      .max(255)
      .optional()
      // Only spaces search for nothing, so they list everyone.
      .transform((value) => (value?.trim() ? value.trim() : undefined)),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(V3_COLLABORATOR_CANDIDATES_MAX_LIMIT)
      .default(V3_COLLABORATOR_CANDIDATES_DEFAULT_LIMIT),
  })
  .strict();

export type TV3SurveyCollaboratorCandidatesQuery = z.infer<typeof ZV3SurveyCollaboratorCandidatesQuery>;
