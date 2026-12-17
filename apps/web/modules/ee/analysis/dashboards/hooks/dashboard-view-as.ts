"use client";

import { createContext, useContext } from "react";

/** Only the member resolved by the server page can put dashboard reads into View as mode. */
export const DashboardViewAsContext = createContext<string | null | undefined>(undefined);

export const useDashboardViewAs = () => {
  const viewAs = useContext(DashboardViewAsContext);
  if (viewAs === undefined) throw new Error("Dashboard reads require DashboardViewAsContext");
  return viewAs;
};
