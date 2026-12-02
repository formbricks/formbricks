import { Viewport } from "next";
import { getTranslate } from "@/lingodotdev/server";
import { LinkSurveyBootRecovery } from "@/modules/survey/link/components/link-survey-boot-recovery";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1.0,
  viewportFit: "contain",
};

export const LinkSurveyLayout = async ({ children }: { readonly children: React.ReactNode }) => {
  const t = await getTranslate();

  // Landmarks (<header>/<main>/<footer>) are applied inside LinkSurveyWrapper so
  // the footer/logo sit outside <main> and resolve as contentinfo/banner.
  // The boot watchdog itself is in the root layout, which streams before this one (ENG-7616).
  return (
    <div className="h-dvh">
      <LinkSurveyBootRecovery message={t("s.survey_could_not_load")} reloadLabel={t("common.reload_page")} />
      {children}
    </div>
  );
};
