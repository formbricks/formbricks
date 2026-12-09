import { getFeedbackSourcesWithMappings } from "@/lib/feedback-source/service";
import { hasWorkspaceFeedbackRecords } from "@/modules/ee/analysis/lib/feedback-records";
import { getAuthorizedWorkspaceFeedbackDirectories } from "@/modules/ee/unify-feedback/lib/access";

export async function getFeedbackDataAvailability(userId: string, workspaceId: string) {
  // The records probe runs alongside the authorization checks rather than after them (ENG-3794). It covers
  // the same directories: authorization either allows every directory of the workspace or throws, and its
  // answer is only read once authorization has passed.
  const [directories, feedbackSources, hasFeedbackRecords] = await Promise.all([
    getAuthorizedWorkspaceFeedbackDirectories(userId, workspaceId),
    getFeedbackSourcesWithMappings(workspaceId),
    hasWorkspaceFeedbackRecords(workspaceId),
  ]);

  if (directories.length === 0) {
    return { status: "no-directory" as const, directories, feedbackSources };
  }

  return {
    status: hasFeedbackRecords ? ("ready" as const) : ("no-records" as const),
    directories,
    feedbackSources,
    hasFeedbackRecords,
  };
}
