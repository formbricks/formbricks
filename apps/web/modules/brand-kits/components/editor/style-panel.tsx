"use client";

import type { TBrandKitEmailLook } from "@/modules/brand-kits/lib/kit-look";

/** A color dot for a folded panel's summary. */
export const Swatch = ({ color }: Readonly<{ color: string }>) => (
  <span
    aria-hidden="true"
    className="size-3.5 shrink-0 rounded-full border border-slate-300"
    style={{ backgroundColor: color }}
  />
);

/**
 * A tiny email in a kit's email colors (a Send email step's kit picker): the Canvas background, the card on
 * it in Card background, and a Brand bar where the email's button sits. Decorative: the control it sits in
 * carries the name. The border keeps a white canvas visible on a white menu.
 */
export const EmailLookSwatch = ({ look }: Readonly<{ look: TBrandKitEmailLook }>) => (
  <span
    aria-hidden="true"
    className="flex h-4 w-[22px] shrink-0 items-center justify-center rounded-[3px] border border-slate-300"
    style={{ backgroundColor: look.canvasBackground }}>
    <span className="relative h-[9px] w-3.5 rounded-[2px]" style={{ backgroundColor: look.cardBackground }}>
      <span
        className="absolute bottom-[1.5px] left-[1.5px] h-[2.5px] w-1.5 rounded-[1px]"
        style={{ backgroundColor: look.brand }}
      />
    </span>
  </span>
);
