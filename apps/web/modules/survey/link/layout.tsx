import { Viewport } from "next";
import { getServerCspNonce } from "@/lib/csp/server-nonce";
import { getTranslate } from "@/lingodotdev/server";
import { LinkSurveyBootRecovery } from "@/modules/survey/link/components/link-survey-boot-recovery";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1.0,
  viewportFit: "contain",
};

export const LinkSurveyLayout = async ({ children }: { readonly children: React.ReactNode }) => {
  const [nonce, t] = await Promise.all([getServerCspNonce(), getTranslate()]);

  // Landmarks (<header>/<main>/<footer>) are applied inside LinkSurveyWrapper so
  // the footer/logo sit outside <main> and resolve as contentinfo/banner.
  // The boot recovery comes first, so its watchdog listens before the page's own scripts run.
  return (
    <div className="h-dvh">
      <LinkSurveyBootRecovery
        nonce={nonce}
        message={t("s.survey_could_not_load")}
        reloadLabel={t("common.reload_page")}
      />
      {children}
    </div>
  );
};
