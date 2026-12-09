import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * The shell of a plan pitch on the License and Billing pages: the License page's plan cards and the
 * Experience Suite band share it, so they read as one set.
 */
export const PlanCardShell = ({
  className,
  children,
  ...props
}: Readonly<React.HTMLAttributes<HTMLElement> & { children: ReactNode }>) => (
  <section
    className={cn("rounded-lg border border-slate-300 bg-slate-100 p-8 shadow-xs", className)}
    {...props}>
    {children}
  </section>
);

/** The white box that holds a plan card's icon. */
export const PlanCardIcon = ({
  className,
  children,
}: Readonly<{ className?: string; children: ReactNode }>) => (
  <div className={cn("w-fit rounded-md border border-slate-200 bg-white p-3", className)}>{children}</div>
);
