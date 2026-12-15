import type { ComponentType } from "react";

/** What the link button may link to besides a web address. */
export interface TEditorLinkTargetOption {
  url: string;
  label: string;
  group?: string;
  selectedLabel?: string;
  /** Shown before the label, as the list it comes from shows it (the @ picker's icon for a Variable). */
  icon?: ComponentType<{ className?: string }>;
}

export interface TEditorLinkTargets {
  /**
   * Each target, stored as the link's `href` exactly as given. `label` is the option's own name in the list;
   * options with the same `group` are listed under it as a heading. `selectedLabel` names the target in the
   * closed field and the link's title, where the heading isn't there to explain it (default: `label`).
   */
  options: readonly TEditorLinkTargetOption[];
  /** Shown in the popover when there is no option and no web address to offer. */
  emptyHint?: string;
}

/** One section of the "Links to" list: options under their `group` heading, or without one. */
export interface TLinkTargetSection {
  group: string | null;
  options: TEditorLinkTargetOption[];
}

/**
 * The "Links to" options in sections, each group once, in the order its first option comes: an option
 * without a group is a section of its own, so the list keeps the order it was given.
 */
export const groupLinkTargetOptions = (options: readonly TEditorLinkTargetOption[]): TLinkTargetSection[] => {
  const sections: TLinkTargetSection[] = [];
  for (const option of options) {
    const group = option.group ?? null;
    const section = group === null ? undefined : sections.find((candidate) => candidate.group === group);
    if (section) section.options.push(option);
    else sections.push({ group, options: [option] });
  }
  return sections;
};

/** How the closed field and the link's title name a target. */
export const getLinkTargetSelectedLabel = (option: TEditorLinkTargetOption): string =>
  option.selectedLabel ?? option.label;

/**
 * Whether a link's target is a Variable (`#recall:…#`) rather than a web address: never shown in the
 * web address field, where it would read as an address to edit.
 */
export const isRecallLinkTarget = (url: string | null): boolean => url?.includes("#recall:") ?? false;
