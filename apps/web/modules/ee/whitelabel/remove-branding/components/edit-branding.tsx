"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TOrganizationBrandingPatchBody } from "@/app/api/internal/organizations/[organizationId]/branding/schemas";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { updateOrganizationBranding } from "@/modules/ee/whitelabel/remove-branding/lib/api-client";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";

type TBrandingSwitch = "linkSurvey" | "appSurvey" | "respondentEmail";

/** The organization branding field each switch writes. */
const BRANDING_FIELD = {
  linkSurvey: "linkSurveyBranding",
  appSurvey: "inAppSurveyBranding",
  respondentEmail: "emailBranding",
} as const satisfies Record<TBrandingSwitch, keyof TOrganizationBrandingPatchBody>;

interface EditBrandingProps {
  readonly type: TBrandingSwitch;
  readonly isEnabled: boolean;
  readonly organizationId: string;
  readonly isReadOnly?: boolean;
}

export const EditBranding = ({ type, isEnabled, organizationId, isReadOnly }: EditBrandingProps) => {
  const { t } = useTranslation();
  const router = useRouter();
  const [isBrandingEnabled, setIsBrandingEnabled] = useState(isEnabled);
  const [updatingBranding, setUpdatingBranding] = useState(false);

  const toggleBranding = async () => {
    setUpdatingBranding(true);
    const newBrandingState = !isBrandingEnabled;
    setIsBrandingEnabled(newBrandingState);

    try {
      await updateOrganizationBranding({
        organizationId,
        body: { [BRANDING_FIELD[type]]: newBrandingState },
      });
      toast.success(
        newBrandingState
          ? t("workspace.look.formbricks_branding_shown")
          : t("workspace.look.formbricks_branding_hidden")
      );
      router.refresh();
    } catch (error) {
      // The change was not saved: the switch shows the saved value again, so a retry sends the same change.
      setIsBrandingEnabled(!newBrandingState);
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
    setUpdatingBranding(false);
  };

  return (
    <div className="flex items-center gap-x-2">
      <Switch
        id={`branding-${type}`}
        checked={isBrandingEnabled}
        onCheckedChange={toggleBranding}
        disabled={updatingBranding || isReadOnly}
      />
      <Label htmlFor={`branding-${type}`}>
        {type === "respondentEmail"
          ? t("workspace.look.show_formbricks_branding_in_respondent_emails")
          : t("workspace.look.show_formbricks_branding_in", {
              type: type === "linkSurvey" ? t("common.link") : t("common.app"),
            })}
      </Label>
    </div>
  );
};
