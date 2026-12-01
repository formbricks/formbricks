import type { Workspace } from "@formbricks/database/prisma-browser";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";

/**
 * A workspace row with the theme and logo of its Workspace default kit (ADR-0065), and without any Custom
 * CSS (source, compiled output and the previous revision, up to ~400 KB). The general workspace getters
 * leave the CSS out so it never reaches the browser; Custom CSS is read through
 * `getWorkspaceCustomCssRecord` instead (ENG-2949).
 */
export type TWorkspaceWithoutCustomCss = Workspace & { styling: TWorkspaceStyling; logo: TLogo | null };
