"use client";

import type { ReactNode } from "react";

type FeaturedCardProps = {
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
};

/** A card above the survey list that starts a survey: an icon over a title and a description. */
export const FeaturedCard = ({ disabled, onClick, children }: Readonly<FeaturedCardProps>) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className="relative flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-white p-5 text-center shadow-sm transition-transform duration-150 hover:scale-[1.02] hover:border-slate-300 disabled:opacity-60">
    {children}
  </button>
);
