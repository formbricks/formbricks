import type { TSurveyCardLogo } from "@formbricks/types/formbricks-surveys";
import { isSafeThemeColor } from "@formbricks/types/styling-values";

/**
 * The brand kit logo at the top of a survey card, for a kit whose logo placement is "On the card"
 * (ENG-7668). Sized like the logo the link page shows above the survey.
 */
export function CardLogo({ logo }: Readonly<{ logo: TSurveyCardLogo }>) {
  return (
    <div className="flex px-4 pt-6">
      <div
        className="rounded-lg"
        // A stored value that is not a color is dropped rather than able to add declarations (ENG-2950).
        style={{ backgroundColor: isSafeThemeColor(logo.bgColor) ? (logo.bgColor ?? undefined) : undefined }}>
        <img
          src={logo.url}
          alt={logo.alt}
          className="max-h-16 w-auto max-w-40 object-contain p-1 md:max-w-56"
        />
      </div>
    </div>
  );
}
