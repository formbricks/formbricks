"use client";

import { createContext } from "react";

/** Only the member resolved by the server page can put dashboard reads into View as mode. */
export const DashboardViewAsContext = createContext<string | null>(null);
