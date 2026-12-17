import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TWorkspaceStatePayload } from "./environmentState";

/**
 * Which SDK asked for the environment. SDK Core adds `?sdk=<platform>&core=<version>`; an Old SDK (any
 * SDK from before SDK Core) adds neither. The parameters are read for this and for logs only: they
 * are not a public API and have no OpenAPI entry (spec section 8).
 */

const SDK_CORE_PLATFORMS = ["web-shell", "ios", "android", "react-native", "flutter"] as const;
// A semver, bounded so a log line never carries more than SDK Core sends.
const CORE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,32})?$/;

export interface TSdkClient {
  /** The platform SDK Core named, or "other" for a value it never sends. */
  sdk: (typeof SDK_CORE_PLATFORMS)[number] | "other";
  core: string | undefined;
}

/** `null` for an Old SDK. The values are user-controlled, so only known shapes are passed on. */
export const readSdkClient = (searchParams: URLSearchParams): TSdkClient | null => {
  const sdk = searchParams.get("sdk");
  if (!sdk) return null;
  const core = searchParams.get("core");
  return {
    sdk: SDK_CORE_PLATFORMS.find((platform) => platform === sdk) ?? "other",
    core: core !== null && CORE_VERSION.test(core) ? core : undefined,
  };
};

/**
 * The values each Old SDK knows: these enums as they stood when SDK Core shipped (ENG-7622 #9). Frozen on
 * purpose, never imported from the live enums: a value added later is new to every Old SDK, and the old
 * JS Core and the iOS SDK fail on a value they don't know.
 */
const OLD_SDK_VALUES = {
  displayOption: ["displayOnce", "displayMultiple", "respondMultiple", "displaySome"],
  placement: ["bottomLeft", "bottomRight", "topLeft", "topRight", "center"],
  overlay: ["none", "light", "dark"],
} as const satisfies Record<string, readonly string[]>;

// What an Old SDK gets in place of a workspace default it doesn't know. No survey it receives uses that
// default (they are left out below), so these only keep the response readable. The database defaults.
const OLD_SDK_WORKSPACE_FALLBACK = { placement: "bottomRight", overlay: "none" } as const;

// No value is not a new value.
const isKnown = (known: readonly string[], value: unknown): boolean =>
  value === null || value === undefined || (typeof value === "string" && known.includes(value));

type TSettings = Pick<TWorkspaceStatePayload["workspace"], "placement" | "overlay">;

/** A survey's effective values, resolved the way every Old SDK resolves them: its own, else the workspace's. */
const usesOnlyOldSdkValues = (survey: TJsWorkspaceStateSurvey, settings: TSettings | undefined): boolean =>
  isKnown(OLD_SDK_VALUES.displayOption, survey.displayOption) &&
  isKnown(OLD_SDK_VALUES.placement, survey.workspaceOverwrites?.placement ?? settings?.placement) &&
  isKnown(OLD_SDK_VALUES.overlay, survey.workspaceOverwrites?.overlay ?? settings?.overlay);

const withOldSdkDefaults = <T extends TSettings>(settings: T): T => ({
  ...settings,
  placement: isKnown(OLD_SDK_VALUES.placement, settings.placement)
    ? settings.placement
    : OLD_SDK_WORKSPACE_FALLBACK.placement,
  overlay: isKnown(OLD_SDK_VALUES.overlay, settings.overlay)
    ? settings.overlay
    : OLD_SDK_WORKSPACE_FALLBACK.overlay,
});

/**
 * The Old SDK rule (ENG-7622 #9): an Old SDK never gets a display option, placement or overlay value
 * newer than itself. A survey that uses one is left out, and a new workspace default is replaced. The
 * state is shared through the cache, so this returns a copy and never changes it.
 */
export const forOldSdk = (data: TWorkspaceStatePayload): TWorkspaceStatePayload => {
  // The legacy `project` alias carries the same settings for SDKs from before the rename.
  const { project, ...rest } = data as TWorkspaceStatePayload & { project?: TSettings };
  const settings = data.workspace as TSettings | undefined;

  return {
    ...rest,
    surveys: data.surveys.filter((survey) => usesOnlyOldSdkValues(survey, settings)),
    ...(settings ? { workspace: withOldSdkDefaults(data.workspace) } : {}),
    ...(project ? { project: withOldSdkDefaults(project) } : {}),
  };
};
