import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { COLOR_DEFAULTS } from "@/lib/styling/constants";
import type { TBrandKitSummary } from "../types";
import type { TBrandKitUsage } from "./kit-errors";

const DEFAULT_PAGE_COLOR = "#f8fafc";
const DEFAULT_ROUNDNESS = 8;

export type TBrandKitSwatch = {
  pageColor: string;
  cardColor: string;
  cardBorderColor: string;
  headlineColor: string;
  buttonColor: string;
  roundness: number | string;
};

/**
 * The colors of a kit card's small survey: the kit's light theme (link surveys always render light),
 * Formbricks' defaults where the kit sets nothing. An image or animation background shows as the page
 * default: the card is a swatch, not a preview.
 */
export const getBrandKitSwatch = (styling: TWorkspaceStyling): TBrandKitSwatch => {
  const brandColor = styling.brandColor?.light ?? COLOR_DEFAULTS.brandColor;
  return {
    pageColor:
      styling.background?.bgType === "color" && styling.background.bg
        ? styling.background.bg
        : DEFAULT_PAGE_COLOR,
    cardColor: styling.cardBackgroundColor?.light ?? COLOR_DEFAULTS.cardBackgroundColor,
    cardBorderColor: styling.cardBorderColor?.light ?? COLOR_DEFAULTS.cardBorderColor,
    headlineColor: styling.elementHeadlineColor?.light ?? COLOR_DEFAULTS.elementHeadlineColor,
    buttonColor: styling.buttonBgColor?.light ?? brandColor,
    roundness: styling.roundness ?? DEFAULT_ROUNDNESS,
  };
};

/** Where a kit is the default, for its card: the organization's default first, then the workspaces. */
export const getDefaultForLabelParts = (kit: {
  isOrganizationDefault: boolean;
  defaultForWorkspaces: { id: string; name: string }[];
}): { isOrganizationDefault: boolean; workspaceNames: string[] } => ({
  isOrganizationDefault: kit.isOrganizationDefault,
  workspaceNames: kit.defaultForWorkspaces.map(({ name }) => name),
});

/**
 * What the blocked delete dialog lists, the way removing a language still used in surveys does: each named
 * survey with its workspace, how many more there are, and the workspaces using the kit as their default.
 */
export const getInUseLines = (
  usage: TBrandKitUsage
): { surveys: string[]; moreSurveys: number; workspaces: string[]; isOrganizationDefault: boolean } => ({
  surveys: usage.surveys.map(({ name, workspaceName }) => `${name} (${workspaceName})`),
  moreSurveys: Math.max(0, usage.surveyCount - usage.surveys.length),
  workspaces: usage.workspaces.map(({ name }) => name),
  isOrganizationDefault: usage.isOrganizationDefault,
});

/** What a delete dialog tells the user the kit still does: its survey count, Workspace defaults, org default. */
export type TBrandKitDeleteUsage = {
  surveyCount: number;
  workspaceNames: string[];
  isOrganizationDefault: boolean;
};

/** The usage the kit list hints at; the server decides the delete, so this only picks the dialog's first view. */
export const getDeleteUsageFromSummary = (
  kit: Pick<TBrandKitSummary, "surveyCount" | "defaultForWorkspaces" | "isOrganizationDefault">
): TBrandKitDeleteUsage => ({
  surveyCount: kit.surveyCount,
  workspaceNames: kit.defaultForWorkspaces.map(({ name }) => name),
  isOrganizationDefault: kit.isOrganizationDefault,
});

/** The usage a refused delete answered with. */
export const getDeleteUsageFromRefusal = (usage: TBrandKitUsage): TBrandKitDeleteUsage => ({
  surveyCount: usage.surveyCount,
  workspaceNames: usage.workspaces.map(({ name }) => name),
  isOrganizationDefault: usage.isOrganizationDefault,
});

export const isBrandKitInUse = ({
  surveyCount,
  workspaceNames,
  isOrganizationDefault,
}: TBrandKitDeleteUsage): boolean => surveyCount > 0 || workspaceNames.length > 0 || isOrganizationDefault;

/** The kits a deleted kit's surveys and workspaces can switch to: every other kit, in the list's order. */
export const getReplacementOptions = <T extends { id: string }>(
  kits: ReadonlyArray<T> | undefined,
  deletedBrandKitId: string
): T[] => (kits ?? []).filter(({ id }) => id !== deletedBrandKitId);
