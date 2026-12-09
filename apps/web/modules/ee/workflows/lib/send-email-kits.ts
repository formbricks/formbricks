import "server-only";
import {
  type TBrandKitEmailSource,
  getUsableBrandKitEmailSources,
  getWorkspaceDefaultBrandKitEmailSource,
} from "@/modules/brand-kits/lib/email-source";

/** The kit a Send email step sends in, and whether that is the Workspace default kit standing in for its own. */
export type TSendEmailStepKit = { kit: TBrandKitEmailSource; isFallback: boolean };

/**
 * The brand kit Send email steps send in, one per step's `brandKitId`, in order (ADR 0096): the step's own
 * kit when that kit belongs to the workspace's organization and is available in the workspace; otherwise
 * (gone, unavailable, or none picked, as a step saved by an earlier release) the Workspace default kit,
 * which every workspace has. The one rule for a send and for the step's Preview. One query for the steps'
 * kits, and one more only when a step falls back.
 */
export const getSendEmailStepKits = async (
  workspaceId: string,
  brandKitIds: ReadonlyArray<string | undefined>
): Promise<TSendEmailStepKit[]> => {
  if (brandKitIds.length === 0) return [];
  const usableKits = await getUsableBrandKitEmailSources(
    workspaceId,
    brandKitIds.filter((id): id is string => Boolean(id))
  );
  let defaultKit: Promise<TBrandKitEmailSource> | undefined;
  const kits: TSendEmailStepKit[] = [];
  for (const brandKitId of brandKitIds) {
    const usable = brandKitId ? usableKits.get(brandKitId) : undefined;
    if (usable) {
      kits.push({ kit: usable, isFallback: false });
      continue;
    }
    defaultKit ??= getWorkspaceDefaultBrandKitEmailSource(workspaceId);
    kits.push({ kit: await defaultKit, isFallback: true });
  }
  return kits;
};
