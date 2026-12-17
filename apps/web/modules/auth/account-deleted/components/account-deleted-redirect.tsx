"use client";

import { useEffect } from "react";

interface AccountDeletedRedirectProps {
  redirectUrl: string;
}

/**
 * Performs the post-deletion redirect from the browser, so the destination never has to survive Better
 * Auth's `originCheck` on the emailed callback link (ENG-3260). `replace` rather than `assign`: the
 * callback URL it came from is single-use, so leaving it in history only offers the visitor a dead link.
 *
 * Renders nothing. The surrounding page carries the confirmation text and a link of its own for the moment
 * before this effect runs, or when the redirect does not happen. It is not a no-JavaScript fallback: without
 * JavaScript the root layout's `NoScriptWarning` covers every page, this one included (ENG-3966).
 */
export const AccountDeletedRedirect = ({ redirectUrl }: Readonly<AccountDeletedRedirectProps>) => {
  useEffect(() => {
    globalThis.location.replace(redirectUrl);
  }, [redirectUrl]);

  return null;
};
