"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import formbricks from "@formbricks/js";
import { consumeChurnSurveyMarker } from "@/lib/churn-survey";
import { useCspNonce } from "@/lib/csp/nonce";

interface FormbricksProviderProps {
  workspaceId: string;
  appUrl: string;
  userId?: string | null;
  userEmail?: string | null;
  userName?: string | null;
}

/**
 * Initializes the Formbricks SDK on the client, identifies the logged-in user, and
 * tracks client-side route changes so page-triggered surveys fire on navigation.
 */
export const FormbricksProvider = ({
  workspaceId,
  appUrl,
  userId,
  userEmail,
  userName,
}: Readonly<FormbricksProviderProps>) => {
  const pathname = usePathname();
  const nonce = useCspNonce();

  // Set up the SDK and identify the user.
  useEffect(() => {
    if (!workspaceId) return;

    const setupFormbricks = async () => {
      // The page's CSP applies the survey renderer's styles only with its nonce. Before setup(), as the
      // SDK requires.
      if (nonce) await formbricks.setNonce(nonce);
      await formbricks.setup({ workspaceId, appUrl });

      if (userId) {
        await formbricks.setUserId(userId);
        const attributes: Record<string, string> = {};
        if (userEmail) attributes.email = userEmail;
        const [firstName = "", ...rest] = (userName ?? "").trim().split(/\s+/);
        attributes.firstName = firstName;
        attributes.lastName = rest.join(" ");
        await formbricks.setAttributes(attributes);

        await consumeChurnSurveyMarker({
          storage: globalThis.window?.sessionStorage,
          userId,
          track: (event) => formbricks.track(event),
        });
      }
    };

    // Handle rejections so failed SDK calls don't become unhandled promise rejections.
    setupFormbricks().catch((error) => {
      console.error("Formbricks setup failed:", error);
    });
  }, [workspaceId, appUrl, userId, userEmail, userName, nonce]);

  // Track client-side navigations for page-triggered surveys.
  useEffect(() => {
    if (!workspaceId) return;
    formbricks.registerRouteChange().catch((error) => {
      console.error("Formbricks route change failed:", error);
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new pathname is the route change the SDK is told about
  }, [workspaceId, pathname]);

  return null;
};
