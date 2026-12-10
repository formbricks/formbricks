import type { SegmentWhereInput, SegmentWhereUniqueInput } from "@formbricks/database/prisma";

// Which segments a workspace reaches. A segment belongs to a contact directory, and every workspace on it
// shares its public segments (decision 24); `Segment.workspaceId` only records where one was made.

/**
 * The segments a workspace sees: the shared ones of its contact directory, whichever workspace made them
 * (decision 24), and the private ones of its own surveys. Another workspace's private segments are its
 * surveys' own filters, never listed. Spread it to add more conditions.
 */
export const whereSegmentsOfWorkspace = (workspaceId: string, directoryId: string): SegmentWhereInput => ({
  directoryId,
  OR: [{ isPrivate: false }, { workspaceId }],
});

/**
 * `whereSegmentsOfWorkspace`'s private-segment rule for a segment already read, once its directory is
 * known to be the workspace's: shared, or private to this workspace's own surveys.
 */
export const isSegmentVisibleToWorkspace = (
  segment: { isPrivate: boolean; workspaceId: string | null },
  workspaceId: string
): boolean => !segment.isPrivate || segment.workspaceId === workspaceId;

/**
 * The segments of a contact directory, or of the workspace while it has none (decision 3): a workspace
 * with no directory keeps its segments in the workspace until a directory is picked for it.
 */
export const whereSegmentsOfDirectoryOrWorkspace = (
  directoryId: string | null,
  workspaceId: string
): SegmentWhereInput => (directoryId ? { directoryId } : { workspaceId });

/**
 * Where a survey's private segment is found: its title, the survey's id, in the workspace's directory.
 * A workspace with no directory (decision 3) still gives its app surveys a private segment, keyed in the
 * workspace until a directory is picked for it. That key also finds the survey's own private segment left
 * in a former directory (it keeps the workspace's id): still only that survey's, so it is used as is.
 */
export const privateSegmentKey = (
  workspaceId: string,
  directoryId: string | null,
  surveyId: string
): SegmentWhereUniqueInput =>
  directoryId
    ? { directoryId_title: { directoryId, title: surveyId } }
    : { workspaceId_title: { workspaceId, title: surveyId } };

/**
 * The workspaces a segment write acts through. The app acts from one, the page's. A v3 write is addressed
 * by the contact directory and acts through every linked workspace the caller may write (ADR 0096), all on
 * the same directory. Never empty. The rules that ask "a survey of the caller's workspace" ask it of the
 * whole scope, so a write through several workspaces is held to what each of them allows.
 */
export type TSegmentWorkspaceScope = string | readonly [string, ...string[]];

/** The scope's workspace ids, the first one first (the one a single-workspace read goes through). */
export const workspaceIdsOfScope = (scope: TSegmentWorkspaceScope): [string, ...string[]] =>
  typeof scope === "string" ? [scope] : [scope[0], ...scope.slice(1)];

/** A `workspaceId` condition matching the scope's workspaces. */
export const whereWorkspaceInScope = (scope: TSegmentWorkspaceScope): string | { in: string[] } =>
  typeof scope === "string" ? scope : { in: [...scope] };
