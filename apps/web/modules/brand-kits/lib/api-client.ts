import type { TCustomCssCompiled, TCustomCssInput, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TAllowedFileExtension } from "@formbricks/types/storage";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { handleSignedFileUpload } from "@/modules/storage/file-upload";
import type { TBrandKitEmailDraft, TBrandKitEmailInheritedColors, TBrandKitEmailPatch } from "../email-style";
import type {
  TBrandKit,
  TBrandKitAvailabilityInput,
  TBrandKitLogoPlacement,
  TBrandKitSummary,
  TBrandKitWorkspaceRow,
} from "../types";
import type { TBrandKitLook, TBrandKitOption } from "./kit-look";

const kitsPath = (organizationId: string) =>
  `/api/internal/organizations/${encodeURIComponent(organizationId)}/brand-kits`;

const kitPath = (organizationId: string, brandKitId: string) =>
  `${kitsPath(organizationId)}/${encodeURIComponent(brandKitId)}`;

/** What the kit editor's Save sends, and Rename. Fields left out stay as they are. */
export type TBrandKitUpdateInput = {
  name?: string;
  styling?: TWorkspaceStyling;
  logo?: TLogo | null;
  customCss?: TCustomCssInput | null;
  availability?: TBrandKitAvailabilityInput;
  logoPlacement?: TBrandKitLogoPlacement;
  /** ENG-7667: `null` removes it; a new one needs a plan that can remove branding. */
  faviconUrl?: string | null;
  linkPreviewImageUrl?: string | null;
  /** ENG-7911: merged into the saved email style; a field set to `null` follows the survey style again. */
  email?: TBrandKitEmailPatch;
  /** The kit's `updatedAt` as loaded: a kit changed since answers 409 `brand_kit_changed`. */
  expectedUpdatedAt?: string;
};

/** The kit an editor's image upload is filed under (Decision 4: a kit's images go with the kit). */
export type TBrandKitUploadTarget = { organizationId: string; brandKitId: string };

/** Upload one of the kit's images (logo, favicon, link preview image), filed under the kit. */
export const uploadBrandKitImage = (file: File, { organizationId, brandKitId }: TBrandKitUploadTarget) =>
  handleSignedFileUpload(
    file,
    `${kitPath(organizationId, brandKitId)}/image-uploads`,
    (fileName, fileType) => ({
      fileName,
      fileType,
    })
  );

/** The image types the kit uploads accept for a background (the kit's favicon may also be an .ico). */
export const BRAND_KIT_BACKGROUND_EXTENSIONS: TAllowedFileExtension[] = ["png", "jpeg", "jpg", "webp"];

/**
 * The kit editor's background upload: filed under the kit, like its other images, so it stays with the
 * kit when the workspace the editor previews in is deleted (Decision 4).
 */
export const brandKitBackgroundUpload = (target: TBrandKitUploadTarget) => ({
  uploadFile: (file: File) => uploadBrandKitImage(file, target),
  allowedFileExtensions: BRAND_KIT_BACKGROUND_EXTENSIONS,
});

export type TBrandKitUpdateResult = { kit: TBrandKit; customCssWarnings: TCustomCssWarning[] };

export const fetchBrandKits = ({
  organizationId,
  signal,
}: {
  organizationId: string;
  signal?: AbortSignal;
}): Promise<TBrandKitSummary[]> => getApiData<TBrandKitSummary[]>(kitsPath(organizationId), { signal });

export const fetchBrandKit = ({
  organizationId,
  brandKitId,
  signal,
}: {
  organizationId: string;
  brandKitId: string;
  signal?: AbortSignal;
}): Promise<TBrandKit> => getApiData<TBrandKit>(kitPath(organizationId, brandKitId), { signal });

export const createBrandKit = ({
  organizationId,
  name,
}: {
  organizationId: string;
  name: string;
}): Promise<TBrandKit> =>
  sendApiRequest<TBrandKit>(kitsPath(organizationId), { method: "POST", body: { name } });

/** A copy of the kit, named "Name (copy)"; the server picks the name. */
export const duplicateBrandKit = ({
  organizationId,
  brandKitId,
}: {
  organizationId: string;
  brandKitId: string;
}): Promise<TBrandKit> =>
  sendApiRequest<TBrandKit>(`${kitPath(organizationId, brandKitId)}/copies`, { method: "POST" });

export const updateBrandKit = ({
  organizationId,
  brandKitId,
  input,
}: {
  organizationId: string;
  brandKitId: string;
  input: TBrandKitUpdateInput;
}): Promise<TBrandKitUpdateResult> =>
  sendApiRequest<TBrandKitUpdateResult>(kitPath(organizationId, brandKitId), {
    method: "PATCH",
    body: input,
  });

/**
 * Delete a kit. A kit in use is refused unless `replacementBrandKitId` names the kit its surveys and
 * workspaces switch to.
 */
export const deleteBrandKit = ({
  organizationId,
  brandKitId,
  replacementBrandKitId,
}: {
  organizationId: string;
  brandKitId: string;
  replacementBrandKitId?: string;
}): Promise<void> =>
  sendApiRequest<void>(buildApiUrl(kitPath(organizationId, brandKitId), { replacementBrandKitId }), {
    method: "DELETE",
  });

/** Every workspace of the organization as the kit editor's Settings tab lists them (ENG-7666). */
export const fetchBrandKitWorkspaces = ({
  organizationId,
  brandKitId,
  signal,
}: {
  organizationId: string;
  brandKitId: string;
  signal?: AbortSignal;
}): Promise<TBrandKitWorkspaceRow[]> =>
  getApiData<TBrandKitWorkspaceRow[]>(`${kitPath(organizationId, brandKitId)}/workspaces`, { signal });

/** Make the kit the Organization default kit, the kit new workspaces start with. */
export const setOrganizationDefaultBrandKit = ({
  organizationId,
  brandKitId,
}: {
  organizationId: string;
  brandKitId: string;
}): Promise<{ organizationId: string; defaultBrandKitId: string }> =>
  sendApiRequest(`/api/internal/organizations/${encodeURIComponent(organizationId)}/default-brand-kit`, {
    method: "PUT",
    body: { brandKitId },
  });

const workspacePath = (workspaceId: string) => `/api/internal/workspaces/${encodeURIComponent(workspaceId)}`;

/** The look of the kit a survey uses (its id among it), for a caller who can read the survey. */
export const fetchSurveyBrandKit = ({
  surveyId,
  signal,
}: {
  surveyId: string;
  signal?: AbortSignal;
}): Promise<TBrandKitLook> =>
  getApiData<TBrandKitLook>(`/api/internal/surveys/${encodeURIComponent(surveyId)}/brand-kit`, { signal });

/** The compiled CSS a kit delivers, for the survey editor's preview of a kit picked but not saved. */
export const fetchBrandKitPreviewCss = ({
  workspaceId,
  brandKitId,
  signal,
}: {
  workspaceId: string;
  brandKitId: string;
  signal?: AbortSignal;
}): Promise<{ compiled: TCustomCssCompiled | null }> =>
  getApiData<{ compiled: TCustomCssCompiled | null }>(
    `${workspacePath(workspaceId)}/brand-kits/${encodeURIComponent(brandKitId)}/css`,
    { signal }
  );

/** The kits the caller may use in the workspace, for its pickers (ENG-7663). */
export const fetchWorkspaceBrandKits = ({
  workspaceId,
  signal,
}: {
  workspaceId: string;
  signal?: AbortSignal;
}): Promise<TBrandKitOption[]> =>
  getApiData<TBrandKitOption[]>(buildApiUrl(`${workspacePath(workspaceId)}/brand-kits`), { signal });

/** Make the kit the workspace's Workspace default kit. */
export const setWorkspaceDefaultBrandKit = ({
  workspaceId,
  brandKitId,
}: {
  workspaceId: string;
  brandKitId: string;
}): Promise<{ workspaceId: string; defaultBrandKitId: string }> =>
  sendApiRequest(buildApiUrl(`${workspacePath(workspaceId)}/default-brand-kit`), {
    method: "PUT",
    body: { brandKitId },
  });

/** The kit's sample email rendered from the editor's draft, and what each untouched color field follows. */
export type TBrandKitEmailPreview = {
  subject: string;
  html: string;
  inherited: TBrandKitEmailInheritedColors;
};

/** Render the Email tab's preview from the unsaved draft (ENG-7914). Changes nothing. */
export const fetchBrandKitEmailPreview = ({
  organizationId,
  brandKitId,
  draft,
  signal,
}: {
  organizationId: string;
  brandKitId: string;
  draft: TBrandKitEmailDraft;
  signal?: AbortSignal;
}): Promise<TBrandKitEmailPreview> =>
  sendApiRequest<TBrandKitEmailPreview>(`${kitPath(organizationId, brandKitId)}/email-previews`, {
    method: "POST",
    isRead: true,
    body: draft,
    signal,
  });

/** Email the signed-in user the sample email in the draft's style; only ever to their own address. */
export const sendBrandKitTestEmail = ({
  organizationId,
  brandKitId,
  draft,
}: {
  organizationId: string;
  brandKitId: string;
  draft: TBrandKitEmailDraft;
}): Promise<{ emailSent: boolean }> =>
  sendApiRequest<{ emailSent: boolean }>(`${kitPath(organizationId, brandKitId)}/test-emails`, {
    method: "POST",
    body: draft,
  });
