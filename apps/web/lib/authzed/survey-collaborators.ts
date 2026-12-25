import "server-only";
import { getAuthzedClient } from "./client";
import { isAuthzedEnabled } from "./config";
import { queueAuthzedOutboxEvents } from "./outbox-repository";
import { packRelationshipUpdateGroups } from "./relationship-batches";
import {
  type TSurveyProjectionRow,
  expectedSurveyCollaboratorRelationships,
  surveyRelationshipKey,
} from "./survey-relationships";

type TSurveyCollaboratorRow = Pick<
  TSurveyProjectionRow,
  "id" | "teamCollaborators" | "userCollaborators" | "workspaceId"
>;

/**
 * Takes the access a save removes or lowers out of SpiceDB, inside the save's transaction and before it
 * commits (the precedent is `deleteMcpGrantRelationshipsBeforeCommit`): nobody keeps access the save has
 * already reported as gone, and a failure throws, which rolls the save back. Added access is never written
 * here. It follows the commit, so it can't show before it is saved.
 *
 * The caller holds the survey's advisory lock, so no projector can write the old relationships back.
 */
export const deleteLostSurveyCollaboratorsBeforeCommit = async (
  before: TSurveyCollaboratorRow,
  after: TSurveyCollaboratorRow
): Promise<void> => {
  if (!isAuthzedEnabled()) return;
  const kept = new Set(expectedSurveyCollaboratorRelationships(after).map(surveyRelationshipKey));
  const lost = expectedSurveyCollaboratorRelationships(before).filter(
    (relationship) => !kept.has(surveyRelationshipKey(relationship))
  );
  if (lost.length === 0) return;

  // The repair, committed on its own connection before the delete: should the save roll back or the process
  // exit, this event restores what the rows still say. Its delivery waits for the survey's lock, so it
  // applies whichever rows committed. Until then SpiceDB grants less than the rows, never more.
  await queueAuthzedOutboxEvents("survey", [before.id]);
  const client = getAuthzedClient();
  for (const batch of packRelationshipUpdateGroups(
    lost.map((relationship) => [{ operation: "delete", relationship }])
  )) {
    await client.writeRelationships(batch); // NOSONAR: a handful of batches, one write in flight per survey
  }
};
