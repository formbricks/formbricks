import type { TCustomCssInput, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import type { TBrandKit, TBrandKitSummary } from "../types";

const kitsPath = (organizationId: string) =>
  `/api/internal/organizations/${encodeURIComponent(organizationId)}/brand-kits`;

const kitPath = (organizationId: string, brandKitId: string) =>
  `${kitsPath(organizationId)}/${encodeURIComponent(brandKitId)}`;

/** What the kit editor's Style tab saves, and Rename. Fields left out stay as they are. */
export type TBrandKitUpdateInput = {
  name?: string;
  styling?: TWorkspaceStyling;
  logo?: TLogo | null;
  customCss?: TCustomCssInput | null;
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
