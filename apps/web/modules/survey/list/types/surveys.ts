import { z } from "zod";
import { Language, Workspace } from "@formbricks/database/prisma";
import { ZSurveyStatus, ZSurveyVisibility } from "@formbricks/types/surveys/types";

export const ZSurvey = z.object({
  id: z.string(),
  name: z.string(),
  workspaceId: z.string(),
  type: z.enum(["link", "app", "website", "web"]), //we can replace this with ZSurveyType after we remove "web" from schema
  status: ZSurveyStatus,
  publishOn: z.date().nullable(),
  archivedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  responseCount: z.number(),
  completedResponseCount: z.number(),
  creator: z
    .object({
      name: z.string(),
    })
    .nullable(),
  singleUse: z
    .object({
      enabled: z.boolean(),
      isEncrypted: z.boolean(),
    })
    .nullable(),
  visibility: ZSurveyVisibility,
  ownerId: z.string().nullable(),
  owner: z.object({ name: z.string() }).nullable(),
  /** The first ones by name, teams first, and how many there are. */
  collaborators: z.object({ names: z.array(z.string()), total: z.number().int() }),
  visibilityVersion: z.number().int(),
  visibilityProjectedVersion: z.number().int(),
});

export type TSurvey = z.infer<typeof ZSurvey>;

export interface TWorkspaceWithLanguages extends Pick<Workspace, "id"> {
  languages: Pick<Language, "code" | "alias">[];
}
