"use client";

import { useEffect } from "react";
import { markLinkSurveyBooted } from "@/modules/survey/link/lib/boot-recovery";

/** Tells the boot watchdog (`boot-recovery.ts`) that React is running on this page. */
export const LinkSurveyBootMarker = () => {
  useEffect(() => {
    markLinkSurveyBooted(window);
  }, []);

  return null;
};
