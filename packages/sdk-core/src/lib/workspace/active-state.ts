import type { TConfig, TWorkspaceState } from "@/types/config";

/*
 * ADR 0073: on a 6.3+ server the Targeting list is saved under `targeting`, beside a `workspace` that only
 * older readers (the old JS Core, older SDK Core copies) use. SDK Core reads `targeting` when there is one,
 * and `workspace` only when there isn't: on the `/environment` fallback, or in data an older reader saved.
 */

/** The state SDK Core targets from: its surveys, action classes, settings and creatives. */
export const getActiveState = (config: Pick<TConfig, "workspace" | "targeting">): TWorkspaceState =>
  config.targeting ?? config.workspace;

/** Saves `state` where `getActiveState` reads it: under `targeting` when there is one, else `workspace`. */
export const setActiveState = (
  config: Pick<TConfig, "targeting">,
  state: TWorkspaceState
): Pick<TConfig, "workspace"> | Pick<TConfig, "targeting"> =>
  config.targeting ? { targeting: state } : { workspace: state };

/** A fetched state, and whether it is the Targeting list or the `/environment` fallback. */
export interface TFetchedState {
  state: TWorkspaceState;
  isTargetingList: boolean;
}

/**
 * Where a fetched state is saved. The `/environment` state goes under `workspace`, as before the Targeting
 * list, and drops `targeting`. The Targeting list goes under `targeting`, and a `workspace` already there
 * stays as it is. Without one, an expired one with no surveys is written: older readers then refetch
 * `/environment` and keep the user, where a missing `workspace` would make them start over.
 */
export const placeFetchedState = (
  previous: Partial<Pick<TConfig, "workspace">> | null,
  { state, isTargetingList }: TFetchedState
): Pick<TConfig, "workspace" | "targeting"> => {
  if (!isTargetingList) return { workspace: state, targeting: undefined };
  return {
    targeting: state,
    workspace: previous?.workspace ?? { expiresAt: new Date(0), data: { ...state.data, surveys: [] } },
  };
};
