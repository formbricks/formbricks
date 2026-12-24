import { AuthorizationError } from "@formbricks/types/errors";

/** Errors of the kit CRUD service (`kits.ts`); the internal routes map each to a problem response. */

export class BrandKitNotFoundError extends Error {
  constructor() {
    super("Brand kit not found");
    this.name = "BrandKitNotFoundError";
  }
}

export class BrandKitNameTakenError extends Error {
  constructor() {
    super("A brand kit with this name already exists in the organization");
    this.name = "BrandKitNameTakenError";
  }
}

export class BrandKitNameRequiredError extends Error {
  constructor() {
    super("A brand kit needs a name");
    this.name = "BrandKitNameRequiredError";
  }
}

/** Every plan has one kit; another needs the brand-kits feature (ENG-7130). */
export class BrandKitsPlanRequiredError extends Error {
  constructor() {
    super(
      "Every plan has one brand kit. More brand kits need Formbricks Pro on Cloud or a Formbricks license when self-hosting."
    );
    this.name = "BrandKitsPlanRequiredError";
  }
}

/**
 * The organization already has `BRAND_KIT_ORGANIZATION_LIMIT` kits: delete one first. Creating a kit, or a
 * workspace that would get a fresh kit (`message` says which), both answer it (422).
 */
export class BrandKitLimitReachedError extends Error {
  constructor(
    readonly count: number,
    readonly limit: number,
    message = `An organization can have at most ${limit} brand kits. Delete one to create another.`
  ) {
    super(message);
    this.name = "BrandKitLimitReachedError";
  }
}

/** A new favicon or link preview image needs a plan that can remove branding (ENG-7667). */
export class BrandKitImagesPlanRequiredError extends Error {
  constructor() {
    super(
      "A brand kit's favicon and link preview image need a plan that can remove branding: Formbricks Cloud's hide-branding or an Enterprise licence"
    );
    this.name = "BrandKitImagesPlanRequiredError";
  }
}

/**
 * A kit's image fields: the logo, favicon, link preview image, the styling (its background) and the
 * email style (its own logo).
 */
export type TBrandKitImageField = "logo" | "faviconUrl" | "linkPreviewImageUrl" | "styling" | "email";

/**
 * A save sets a new stored image outside the kit's own folder (`/storage/{brandKitId}/public/…`) and
 * outside every existing workspace of the kit's organization: another organization's file, a private
 * one, or one of a workspace deleted while the save waited (ADR-0067). An image the kit already shows,
 * such as an upgraded kit's logo kept after its workspace was deleted, stays valid (422).
 */
export class BrandKitImageLocationError extends Error {
  constructor(readonly field: TBrandKitImageField) {
    super(
      `${field} names a stored file outside this brand kit's organization. Upload the image to a workspace of the organization or to the brand kit, or use an http(s) URL.`
    );
    this.name = "BrandKitImageLocationError";
  }
}

/**
 * What still uses a kit: its surveys, its workflows and its Pop-ups (the first few of each, and how
 * many), its Workspace defaults, the org default. A workflow uses the kit through its draft or its live
 * version; an archived one doesn't (ADR 0097). A Pop-up uses it whatever its status, archived too: its
 * row names the kit (ADR 0109).
 */
export type TBrandKitUsage = {
  surveys: { id: string; name: string; workspaceId: string; workspaceName: string }[];
  surveyCount: number;
  workflows: { id: string; name: string; workspaceId: string; workspaceName: string }[];
  workflowCount: number;
  popups: { id: string; name: string; workspaceId: string; workspaceName: string }[];
  popupCount: number;
  workspaces: { id: string; name: string }[];
  isOrganizationDefault: boolean;
};

/**
 * A kit is deleted only when nothing uses it: no survey, no workflow, no Pop-up, no Workspace default,
 * not the org default.
 */
export class BrandKitInUseError extends Error {
  readonly usage: TBrandKitUsage;

  constructor(usage: TBrandKitUsage) {
    super("The brand kit is still in use, so it was not deleted");
    this.name = "BrandKitInUseError";
    this.usage = usage;
  }
}

/**
 * The kit a delete moves its surveys and workspaces to is the kit itself or not a kit of the organization
 * (422); nothing is deleted or moved.
 */
export class BrandKitReplacementInvalidError extends Error {
  constructor() {
    super("The replacement must be another brand kit of the organization");
    this.name = "BrandKitReplacementInvalidError";
  }
}

/**
 * Narrowing a kit's availability is refused while a workspace it would leave still uses it: that
 * workspace's surveys or workflows, or its Workspace default kit (ENG-7666). Nothing in use is reassigned
 * automatically (only archived workflows' steps move, to their workspace's default kit, on a narrowing that
 * goes through). `usage` lists only what the removed workspaces use.
 */
export class BrandKitAvailabilityInUseError extends Error {
  readonly usage: TBrandKitUsage;

  constructor(usage: TBrandKitUsage) {
    super("Workspaces you removed still use this brand kit, so its availability was not changed");
    this.name = "BrandKitAvailabilityInUseError";
    this.usage = usage;
  }
}

/** A kit is made available only in workspaces of its own organization. */
export class BrandKitWorkspaceNotFoundError extends Error {
  constructor() {
    super("A selected workspace is not a workspace of this organization");
    this.name = "BrandKitWorkspaceNotFoundError";
  }
}

/**
 * A kit the caller can't use in the workspace (ADR-0068): unknown or of another organization
 * (`not_found`), or not available there or not usable by the caller (`not_available`). An
 * `AuthorizationError`, so callers that answer those with 403 keep doing so; v3 answers `not_found` 404.
 */
export class BrandKitNotUsableError extends AuthorizationError {
  constructor(
    readonly reason: "not_found" | "not_available",
    readonly brandKitId: string
  ) {
    super(
      reason === "not_found" ? "Brand kit not found" : "This brand kit is not available in this workspace"
    );
    this.name = "BrandKitNotUsableError";
  }
}

/** The kit changed since the `updatedAt` the caller read (its precondition): nothing was written. */
/**
 * A Workspace or Organization default kit write whose `expectedUpdatedAt` no longer matches the
 * workspace or organization: it changed since the caller read it, and nothing was written (409).
 */
export class DefaultBrandKitOwnerChangedError extends Error {
  constructor(
    readonly owner: "organization" | "workspace",
    readonly expectedUpdatedAt: Date,
    readonly currentUpdatedAt: Date
  ) {
    super(`The ${owner} changed since it was last read`);
    this.name = "DefaultBrandKitOwnerChangedError";
  }
}

export class BrandKitChangedError extends Error {
  constructor(
    readonly expectedUpdatedAt: Date,
    readonly currentUpdatedAt: Date
  ) {
    super("The brand kit changed since it was last read");
    this.name = "BrandKitChangedError";
  }
}
