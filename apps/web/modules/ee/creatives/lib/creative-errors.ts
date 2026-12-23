import type { InvalidParam } from "@/app/api/v3/lib/response";

/** What a creative write throws when it refuses the change; the operations map each to a problem. */

/** The write's resulting creative is invalid, or archived and read-only: a 422 with these params. */
export class CreativeInvalidError extends Error {
  constructor(
    readonly invalidParams: InvalidParam[],
    message = "The creative failed validation"
  ) {
    super(message);
    this.name = "CreativeInvalidError";
  }
}

/** A reference in the write that the database refused: an ineligible survey, an unknown action. */
export class CreativeReferenceError extends CreativeInvalidError {
  constructor(invalidParams: InvalidParam[]) {
    super(invalidParams, "Creative references failed validation");
    this.name = "CreativeReferenceError";
  }
}

/** The creative changed since the `updatedAt` the caller read (its precondition): nothing was written. */
export class CreativeChangedError extends Error {
  constructor(
    readonly expectedUpdatedAt: Date,
    readonly currentUpdatedAt: Date
  ) {
    super("The creative changed since it was last read");
    this.name = "CreativeChangedError";
  }
}
