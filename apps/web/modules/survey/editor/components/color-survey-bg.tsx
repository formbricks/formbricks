import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { ColorPicker } from "@/modules/ui/components/color-picker";

interface ColorSurveyBgProps {
  readonly handleBgChange: (bg: string, bgType: string) => void;
  readonly colors: string[];
  readonly background: string;
}

export const ColorSurveyBg = ({ handleBgChange, colors, background }: ColorSurveyBgProps) => {
  const { t } = useTranslation();
  const [color, setColor] = useState(background || "#FFFFFF");

  const handleBg = (presetColor: string) => {
    setColor(presetColor);
    handleBgChange(presetColor, "color");
  };
  return (
    <div>
      <div className="w-full max-w-xs py-2">
        <ColorPicker color={color} onChange={handleBg} />
      </div>
      <div className="flex flex-wrap gap-4">
        {colors.map((presetColor) => {
          return (
            <Button
              variant="ghost"
              size="icon"
              type="button"
              className={`size-16 cursor-pointer rounded-lg border border-slate-300 ${
                color === presetColor ? "border-4 border-slate-500" : ""
              }`}
              key={presetColor}
              aria-label={t("workspace.surveys.edit.set_background_color", { color: presetColor })}
              style={{ backgroundColor: presetColor }}
              onClick={() => handleBg(presetColor)}
            />
          );
        })}
      </div>
    </div>
  );
};
