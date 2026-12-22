import { useState } from "react";
import { HexColorPicker } from "react-colorful";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";

interface PopoverPickerProps {
  readonly color: string;
  readonly onChange: (v: string) => void;
  readonly disabled?: boolean;
}

export const PopoverPicker = ({ color, onChange, disabled = false }: PopoverPickerProps) => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Popover open={isOpen} onOpenChange={disabled ? undefined : setIsOpen}>
      <PopoverTrigger asChild>
        <button
          id="color-picker"
          aria-disabled={disabled}
          aria-label={t("common.pick_a_color")}
          type="button"
          className="h-6 w-10 shrink-0 cursor-pointer rounded-sm border border-slate-200"
          style={{ backgroundColor: color, opacity: disabled ? 0.5 : 1 }}
          onClick={(e) => {
            e.preventDefault();
            if (!disabled) {
              setIsOpen((prev) => !prev);
            }
          }}
        />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto p-2">
        <HexColorPicker color={color} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
};
