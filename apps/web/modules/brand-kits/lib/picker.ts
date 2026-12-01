import type { TBrandKitLook, TBrandKitOption, TKitLookFields } from "./kit-look";

/**
 * What a kit picker shows (ENG-7663): the kits usable in the workspace, and the one picked. The current
 * kit is always among them: a survey or workspace whose kit is no longer available there still shows it,
 * first, until another is picked. While the list loads, or if it fails, only the current kit shows. The
 * list's look of the current kit wins over the one the page loaded, which may be older.
 */
export const getPickerBrandKits = ({
  usable,
  current,
}: Readonly<{
  usable: ReadonlyArray<TBrandKitOption> | undefined;
  current: TBrandKitOption;
}>): { kits: TBrandKitOption[]; selected: TBrandKitOption } => {
  if (!usable) return { kits: [current], selected: current };
  const listed = usable.find((kit) => kit.id === current.id);
  if (listed) return { kits: [...usable], selected: listed };
  return { kits: [current, ...usable], selected: current };
};

/** A workspace-shaped object that renders with the kit's theme and logo (editor and previews). */
export const withBrandKitLook = <
  T extends Pick<TKitLookFields, "styling"> & { logo?: TKitLookFields["logo"] },
>(
  workspace: T,
  kit: Pick<TBrandKitLook, "styling" | "logo" | "logoPlacement">
): T => ({ ...workspace, styling: kit.styling, logo: kit.logo, logoPlacement: kit.logoPlacement });

/**
 * The kit CSS the survey editor previews (review fix 10): the saved kit's live CSS, or for a kit picked but
 * not saved yet its own compiled CSS, read from the server — none while that read is pending, never the
 * previous kit's.
 */
export const getPickedBrandKitPreviewCss = <T>({
  isSavedKitPicked,
  savedKitCss,
  pickedKitCss,
}: Readonly<{
  isSavedKitPicked: boolean;
  savedKitCss: T | null;
  pickedKitCss: T | null | undefined;
}>): T | null => (isSavedKitPicked ? savedKitCss : (pickedKitCss ?? null));
