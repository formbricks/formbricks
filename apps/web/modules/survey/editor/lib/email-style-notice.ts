import { brandKitEditorPath } from "@/modules/brand-kits/lib/routes";

type TEmailStyleNoticeInput = Readonly<{
  /** The survey uses its own styling ("Use custom styling for this survey" on, on a kit that allows it). */
  isCustomStylingOn: boolean;
  organizationId: string;
  /** `styleSurveyEmails: false`: the kit keeps its survey emails in Formbricks' look. Left out: styled. */
  brandKit: Readonly<{ id: string; name: string; styleSurveyEmails?: boolean }>;
  /** Owners and managers, who may open the kit editor. */
  canEditBrandKits: boolean;
}>;

export type TEmailStyleNotice = Readonly<{
  kitName: string;
  /** What the survey's emails look like: the kit's email style, or Formbricks' look. */
  look: "kit" | "formbricks";
  /** The kit editor's Email tab, or null for someone who can't edit the kit. */
  editEmailStyleHref: string | null;
}>;

/**
 * The Styling tab's note on how the survey's emails look. A survey's own styling never reaches its emails
 * (ADR-0098): they use the email style of the survey's kit, said while the survey uses its own styling. A
 * kit that keeps its survey emails in Formbricks' look (ADR-0098 update) is said whatever the survey's styling.
 */
export const getEmailStyleNotice = ({
  isCustomStylingOn,
  organizationId,
  brandKit,
  canEditBrandKits,
}: TEmailStyleNoticeInput): TEmailStyleNotice | null => {
  const look = brandKit.styleSurveyEmails === false ? "formbricks" : "kit";
  if (look === "kit" && !isCustomStylingOn) return null;
  return {
    kitName: brandKit.name,
    look,
    editEmailStyleHref: canEditBrandKits ? brandKitEditorPath(organizationId, brandKit.id, "email") : null,
  };
};
