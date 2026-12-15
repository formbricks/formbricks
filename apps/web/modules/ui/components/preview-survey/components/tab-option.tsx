import { ReactNode } from "react";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface TabOptionProps {
  active: boolean;
  icon: ReactNode;
  onClick: () => void;
  /** Accessible name and tooltip — the button renders an icon only. */
  label: string;
}

export const TabOption = ({ active, icon, onClick, label }: Readonly<TabOptionProps>) => {
  return (
    <TooltipRenderer tooltipContent={label} triggerClass="flex">
      <button
        type="button"
        className={`${active ? "rounded-full bg-slate-200" : ""} cursor-pointer`}
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}>
        {icon}
      </button>
    </TooltipRenderer>
  );
};
