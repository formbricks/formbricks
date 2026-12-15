"use client";

import { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { InfoTooltip } from "@/modules/ui/components/info-tooltip";
import { Label } from "@/modules/ui/components/label";

export function LanguageLabels() {
  const { t } = useTranslation();
  return (
    <div className="mb-2 grid w-full grid-cols-4 gap-4">
      <Label htmlFor="languagesId">{t("workspace.languages.language")}</Label>
      <Label htmlFor="languagesId">{t("workspace.languages.identifier")}</Label>
      <Label className="flex items-center gap-x-2" htmlFor="Alias">
        <span>{t("workspace.languages.alias")}</span> <AliasTooltip t={t} />
      </Label>
    </div>
  );
}

function AliasTooltip({ t }: Readonly<{ t: TFunction }>) {
  return (
    <InfoTooltip label={t("workspace.languages.alias_tooltip_label")}>
      {t("workspace.languages.alias_tooltip")}
    </InfoTooltip>
  );
}
