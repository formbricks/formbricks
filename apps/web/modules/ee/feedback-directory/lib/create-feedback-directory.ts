import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import { ZId } from "@formbricks/types/common";
import { DatabaseError, InvalidInputError } from "@formbricks/types/errors";
import { reconcileFeedbackDirectoryRelationships } from "@/lib/authzed/feedback-directory";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { validateInputs } from "@/lib/utils/validate";
import { lockKnowledgeGraphOrganization } from "@/modules/ee/knowledge-graphs/lib/service";
import {
  assertWorkspacesNotAssignedElsewhere,
  getCommonWorkspaceKnowledgeGraph,
} from "./assignment-validation";

/**
 * Creates a new feedback directory within an organization.
 *
 * @param organizationId - The ID of the organization to create the directory in.
 * @param name - The name for the new directory.
 * @returns The ID of the newly created directory.
 * @throws {ValidationError} If the inputs fail validation.
 * @throws {InvalidInputError} If a directory with the same name already exists in the organization,
 *   or if the name is empty.
 * @throws {DatabaseError} If a Prisma database error occurs.
 * @throws Re-throws any other unexpected errors.
 */
export const createFeedbackDirectory = async (
  organizationId: string,
  name: string,
  workspaceIds?: string[]
): Promise<string> => {
  validateInputs([organizationId, ZId], [name, z.string().trim().min(1, "DIRECTORY_NAME_REQUIRED")]);
  try {
    const directory = await prisma.$transaction(async (tx) => {
      await lockKnowledgeGraphOrganization(tx, organizationId);
      const knowledgeGraphId = await getCommonWorkspaceKnowledgeGraph(tx, organizationId, workspaceIds ?? []);
      await assertWorkspacesNotAssignedElsewhere(tx, undefined, workspaceIds ?? []);
      return tx.feedbackDirectory.create({
        data: {
          name,
          organizationId,
          ...(knowledgeGraphId ? { knowledgeGraphId } : {}),
          workspaces: workspaceIds?.length
            ? { create: workspaceIds.map((workspaceId) => ({ workspaceId })) }
            : undefined,
        },
        select: { id: true },
      });
    });

    await runPostCommitProjection("create_feedback_directory", () =>
      reconcileFeedbackDirectoryRelationships({
        assignments: (workspaceIds ?? []).map((workspaceId) => ({
          feedbackDirectoryId: directory.id,
          workspaceId,
        })),
        feedbackDirectoryIds: [directory.id],
      })
    );

    return directory.id;
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new InvalidInputError("DIRECTORY_NAME_DUPLICATE");
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};
