import { brandKitEditorPath } from "@/modules/brand-kits/lib/routes";

type TEmailStyleNoticeInput = Readonly<{
  /** The survey uses its own styling ("Use custom styling for this survey" on, on a kit that allows it). */
  isCustomStylingOn: boolean;
  organizationId: string;
  brandKit: Readonly<{ id: string; name: string }>;
  /** Owners and managers, who may open the kit editor. */
  canEditBrandKits: boolean;
}>;

export type TEmailStyleNotice = Readonly<{
  kitName: string;
  /** The kit editor's Email tab, or null for someone who can't edit the kit. */
  editEmailStyleHref: string | null;
}>;

/**
 * The Styling tab's note that a survey's own styling never reaches its emails (ADR-0099): they use the
 * email style of the survey's kit. Shown only while the survey uses its own styling.
 */
export const getEmailStyleNotice = ({
  isCustomStylingOn,
  organizationId,
  brandKit,
  canEditBrandKits,
}: TEmailStyleNoticeInput): TEmailStyleNotice | null => {
  if (!isCustomStylingOn) return null;
  return {
    kitName: brandKit.name,
    editEmailStyleHref: canEditBrandKits ? brandKitEditorPath(organizationId, brandKit.id, "email") : null,
  };
};
