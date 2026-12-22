import { NEXT_BASE_PATH } from "@/lib/env-client";
import { getTranslate } from "@/lingodotdev/server";
import { Button } from "@/modules/ui/components/button";

/**
 * `callbackUrl` originates in a search param, so callers pass it through `resolveAuthCallbackUrl`
 * (origin-allowlisted against WEBAPP_URL) before it reaches this href. `/auth/login` validates it again
 * with the same helper before redirecting, so that is the layer that actually closes an open redirect —
 * validating here keeps the rendered link from advertising a target login would silently drop.
 * Omitted by every caller that has nothing to return the user to.
 */
export const BackToLoginButton = async ({ callbackUrl }: Readonly<{ callbackUrl?: string | null }>) => {
  const t = await getTranslate();
  // Not a <Link>: someone still signed in is sent on into the app, which would keep this page's policy and
  // block the images of survey content.
  const href = callbackUrl ? `/auth/login?callbackUrl=${encodeURIComponent(callbackUrl)}` : "/auth/login";
  return (
    // asChild makes the anchor the button, so it must not carry its own sizing — Radix Slot
    // concatenates classNames and `h-full` then measures against the card, not the button.
    <Button variant="default" className="h-11 w-full justify-center sm:h-9" asChild>
      <a href={`${NEXT_BASE_PATH}${href}`}>{t("auth.signup.log_in")}</a>
    </Button>
  );
};
