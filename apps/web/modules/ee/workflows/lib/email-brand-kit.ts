import type { TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import { getPickerBrandKits } from "@/modules/brand-kits/lib/picker";
import { brandKitEditorPath } from "@/modules/brand-kits/lib/routes";

/** The kits a Send email step's picker lists, and the one it shows picked. */
export interface TSendEmailBrandKitPicker {
  kits: TBrandKitOption[];
  selected: TBrandKitOption;
}

/**
 * What a Send email step's kit picker shows (ENG-7915, ADR 0096): the kits usable in the workspace, with the
 * step's kit picked. A step without a kit (new, not saved yet) or whose kit is no longer offered shows the
 * Workspace default kit: the server saves a new step with it, and a step whose kit is gone sends in it. Null
 * while the kits load, or when none is offered (a viewer without edit rights gets an empty list).
 */
export const getSendEmailBrandKitPicker = ({
  usable,
  brandKitId,
}: Readonly<{
  usable: ReadonlyArray<TBrandKitOption> | undefined;
  brandKitId: string | undefined;
}>): TSendEmailBrandKitPicker | null => {
  const current =
    usable?.find((kit) => kit.id === brandKitId) ?? usable?.find((kit) => kit.isWorkspaceDefault);
  if (!usable || !current) return null;
  return getPickerBrandKits({ usable, current });
};

/**
 * The CSS custom properties (read by `styles-editor.css`) that paint the Send email body editor's button links
 * in the step kit's resolved Brand and Brand text, as its email sends them (ENG-7920). Undefined while the
 * kits load or for a kit without its email colors: the editor then shows its own dark button.
 */
export const getSendEmailButtonColorVars = (
  kit: TBrandKitOption | undefined
): Record<"--editor-button-bg" | "--editor-button-text", string> | undefined => {
  const look = kit?.emailLook;
  if (!look) return undefined;
  return { "--editor-button-bg": look.brand, "--editor-button-text": look.brandText };
};

/**
 * The Brand kit card's "Edit email style" link: the picked kit's editor on its Email tab, as the survey
 * Styling tab's link (ENG-7918). Only for owners and managers, who may open the kit editor; null before a
 * kit is picked (the kits still load) or for anyone else.
 */
export const getSendEmailBrandKitEditHref = ({
  organizationId,
  canEditBrandKits,
  brandKitId,
}: Readonly<{
  organizationId: string | null;
  canEditBrandKits: boolean;
  /** The kit the picker shows, the Workspace default kit for a step not saved yet. */
  brandKitId: string | undefined;
}>): string | null =>
  canEditBrandKits && organizationId && brandKitId
    ? brandKitEditorPath(organizationId, brandKitId, "email")
    : null;
