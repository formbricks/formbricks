"use client";

import { createContext, useContext } from "react";
import type { TUnlockedOptionText } from "@formbricks/types/surveys/published-lock";

export type TOptionTextUnlocks = {
  /**
   * The option texts an editor unlocked on a published survey (ADR 0069). They stay unlocked until the
   * editor reloads, and every save sends them, which is what lets the server accept the new texts.
   */
  unlockedOptionTexts: readonly TUnlockedOptionText[];
  unlockOptionText: (unlocked: TUnlockedOptionText) => void;
};

const NO_UNLOCKS: TOptionTextUnlocks = { unlockedOptionTexts: [], unlockOptionText: () => {} };

const OptionTextUnlocksContext = createContext<TOptionTextUnlocks>(NO_UNLOCKS);

/** Shares the editor's unlocked option texts with every option field and the save. */
export const OptionTextUnlocksProvider = OptionTextUnlocksContext.Provider;

/** The editor's unlocked option texts; outside the editor there are none and nothing can be unlocked. */
export const useOptionTextUnlocks = (): TOptionTextUnlocks => useContext(OptionTextUnlocksContext);
