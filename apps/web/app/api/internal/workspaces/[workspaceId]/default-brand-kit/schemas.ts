import { z } from "zod";
import { ZId } from "@formbricks/types/common";

/** The kit to make the workspace's Workspace default kit. */
export const ZWorkspaceDefaultBrandKitBody = z.object({ brandKitId: ZId }).strict();

export type TWorkspaceDefaultBrandKitBody = z.infer<typeof ZWorkspaceDefaultBrandKitBody>;

/** A workspace's Workspace default kit, as the Appearance page's Brand kit card sets it. */
export type TWorkspaceDefaultBrandKitResource = { workspaceId: string; defaultBrandKitId: string };
