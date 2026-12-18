"use client";

import { createContext, useContext } from "react";

const HistoryRevisionContext = createContext(0);

/**
 * Counts the survey editor's undos and redos. A field that reads the survey only when it mounts (a
 * rich-text editor, the styling form) re-reads it when this changes, so it shows what the undo
 * restored. Outside the editor it stays 0.
 */
export const HistoryRevisionProvider = HistoryRevisionContext.Provider;

export const useHistoryRevision = (): number => useContext(HistoryRevisionContext);
