export class ContactDirectoryNotFoundError extends Error {
  constructor() {
    super("Contact directory not found");
    this.name = "ContactDirectoryNotFoundError";
  }
}

export class ContactDirectoryNameTakenError extends Error {
  constructor() {
    super("A contact directory with this name already exists in the organization");
    this.name = "ContactDirectoryNameTakenError";
  }
}

export class ContactDirectoryNameRequiredError extends Error {
  constructor() {
    super("A contact directory needs a name");
    this.name = "ContactDirectoryNameRequiredError";
  }
}

/** Carries the workspace ids the request named, so the route can point at them. */
abstract class ContactDirectoryWorkspacesError extends Error {
  readonly workspaceIds: string[];

  constructor(message: string, workspaceIds: string[]) {
    super(message);
    this.workspaceIds = workspaceIds;
  }
}

/** Unknown ids and ids of another organization's workspaces, which must look the same. */
export class ContactDirectoryWorkspacesNotFoundError extends ContactDirectoryWorkspacesError {
  constructor(workspaceIds: string[]) {
    super("Some workspaces were not found in the organization", workspaceIds);
    this.name = "ContactDirectoryWorkspacesNotFoundError";
  }
}

/** A workspace joins a directory only while it has none: no implicit move out of another directory. */
export class ContactDirectoryWorkspacesInOtherDirectoryError extends ContactDirectoryWorkspacesError {
  constructor(workspaceIds: string[]) {
    super("Some workspaces already use another contact directory", workspaceIds);
    this.name = "ContactDirectoryWorkspacesInOtherDirectoryError";
  }
}

/**
 * Directoryless workspaces that bring contacts a previous-release pod wrote, where joining would merge them
 * with the directory's own contacts (decision 15: no merge of contacts).
 */
export class ContactDirectoryWorkspacesNotMovableError extends ContactDirectoryWorkspacesError {
  constructor(workspaceIds: string[]) {
    super("Some workspaces bring contacts that can't join this contact directory", workspaceIds);
    this.name = "ContactDirectoryWorkspacesNotMovableError";
  }
}

/** An archived directory gets workspaces only by being unarchived in the same save (ADR 0064). */
export class ContactDirectoryArchivedError extends Error {
  constructor() {
    super("The contact directory is archived. Unarchive it to add workspaces");
    this.name = "ContactDirectoryArchivedError";
  }
}

/**
 * A link by a caller whose access doesn't cover the directory's contents (ENG-7746, ADR 0070): write on
 * none of its workspaces, or, for a directory with none that still holds contents, access short of the
 * whole organization. Answered as the indistinguishable 403, like a directory that isn't there.
 */
export class ContactDirectoryContentsNotWritableError extends Error {
  constructor() {
    super("The caller can't write the contact directory's contents, which linking a workspace would expose");
    this.name = "ContactDirectoryContentsNotWritableError";
  }
}

/** Only a directory with no workspaces can be archived (ADR 0064). */
export class ContactDirectoryArchiveHasWorkspacesError extends Error {
  constructor() {
    super("A contact directory with workspaces can't be archived");
    this.name = "ContactDirectoryArchiveHasWorkspacesError";
  }
}

/**
 * A save sent the directory's `updatedAt` from an earlier read (`expectedUpdatedAt`, ADR 0035), and the
 * directory changed since: nothing was written.
 */
export class ContactDirectoryChangedError extends Error {
  readonly expectedUpdatedAt: Date;
  readonly currentUpdatedAt: Date;

  constructor(expectedUpdatedAt: Date, currentUpdatedAt: Date) {
    super("The contact directory changed since it was last read");
    this.name = "ContactDirectoryChangedError";
    this.expectedUpdatedAt = expectedUpdatedAt;
    this.currentUpdatedAt = currentUpdatedAt;
  }
}

/** A targeted survey as the unlink refusal lists it: in v3's words, a scheduled survey is `paused`. */
export type TContactDirectoryUnlinkTargetedSurvey = {
  id: string;
  name: string;
  status: "inProgress" | "paused";
};

/**
 * An unlink that named no choice for the workspace's targeted surveys (pause or keep), while it has some:
 * nothing was written. Carries the first of them by name among those the caller can read, how many there
 * are, and how many of them the caller can't read (counted, never named).
 */
export class ContactDirectoryWorkspaceHasTargetedSurveysError extends Error {
  readonly workspaceId: string;
  readonly surveys: TContactDirectoryUnlinkTargetedSurvey[];
  readonly totalCount: number;
  readonly hiddenCount: number;

  constructor(
    workspaceId: string,
    surveys: TContactDirectoryUnlinkTargetedSurvey[],
    { totalCount, hiddenCount }: { totalCount: number; hiddenCount: number }
  ) {
    super(
      "Surveys of this workspace target the contact directory. Choose whether to pause or keep them to unlink it"
    );
    this.name = "ContactDirectoryWorkspaceHasTargetedSurveysError";
    this.workspaceId = workspaceId;
    this.surveys = surveys;
    this.totalCount = totalCount;
    this.hiddenCount = hiddenCount;
  }
}

/**
 * An unlink asked to pause the surveys it cuts off, and some of them are surveys the caller can't write
 * (an API key never writes a member's private survey). Nothing is written; `keep` leaves them, or someone
 * who can write them unlinks.
 */
export class ContactDirectoryPauseUnwritableSurveysError extends Error {
  constructor(readonly workspaceId: string) {
    super(
      "Some surveys this unlink would pause are surveys you can't change. Keep them, or ask someone who can change them to unlink the workspace"
    );
    this.name = "ContactDirectoryPauseUnwritableSurveysError";
  }
}
