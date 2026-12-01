import type { TCustomCssInput, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import type {
  TBrandKit,
  TBrandKitAvailabilityInput,
  TBrandKitLogoPlacement,
  TBrandKitSummary,
  TBrandKitWorkspaceRow,
} from "../types";
import type { TBrandKitOption } from "./kit-look";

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
  /** The kit's `updatedAt` as loaded: a kit changed since answers 409 `brand_kit_changed`. */
  expectedUpdatedAt?: string;
};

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

export const deleteBrandKit = ({
  organizationId,
  brandKitId,
}: {
  organizationId: string;
  brandKitId: string;
}): Promise<void> => sendApiRequest<void>(kitPath(organizationId, brandKitId), { method: "DELETE" });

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
