import { LockIcon, LucideProps } from "lucide-react";
import { ForwardRefExoticComponent, RefAttributes } from "react";
import { OptionCard } from "@/modules/ui/components/option-card";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface OnboardingOptionsContainerProps {
  options: {
    title: string;
    description: string;
    icon: ForwardRefExoticComponent<Omit<LucideProps, "ref"> & RefAttributes<SVGSVGElement>>;
    iconText?: string;
    href?: string;
    onClick?: () => void;
    isLoading?: boolean;
    disabled?: boolean;
    disabledDescription?: string;
    children?: React.ReactNode;
  }[];
}

export const OnboardingOptionsContainer = ({ options }: Readonly<OnboardingOptionsContainerProps>) => {
  return (
    <div className="grid w-full max-w-5xl grid-cols-1 gap-8 text-center sm:grid-cols-2 lg:grid-cols-3">
      {options.map((option) => {
        const Icon = option.icon;
        // A disabled option stays in place with a lock; why it is disabled is in its tooltip, never on a line of its own.
        const lockReason = option.disabled ? option.disabledDescription : undefined;

        return (
          <div key={option.title} className="flex h-full flex-col items-center gap-2">
            <TooltipRenderer
              shouldRender={Boolean(lockReason)}
              tooltipContent={lockReason}
              // The locked card is not a control, so the trigger itself takes focus to reach the reason.
              focusableTrigger
              triggerClass="flex h-full w-full rounded-xl focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:outline-hidden">
              <OptionCard
                size="md"
                title={option.title}
                description={option.description}
                href={option.disabled ? undefined : option.href}
                onSelect={option.onClick}
                loading={option.isLoading ?? false}
                disabled={option.disabled}>
                <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
                  {option.children}
                  <Icon aria-hidden className="size-16 text-slate-600" strokeWidth={1} absoluteStrokeWidth />
                  {lockReason && (
                    <LockIcon aria-hidden className="absolute -top-1 -right-1 size-4 text-slate-600" />
                  )}
                </div>
                {lockReason && <span className="sr-only">{lockReason}</span>}
                {option.iconText && (
                  <p className="w-fit rounded-xl bg-slate-200 px-4 text-sm text-slate-700">
                    {option.iconText}
                  </p>
                )}
              </OptionCard>
            </TooltipRenderer>
          </div>
        );
      })}
    </div>
  );
};
