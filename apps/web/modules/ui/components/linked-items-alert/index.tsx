"use client";

import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";

interface LinkedItemsAlertProps {
  /** What links them to the thing being changed, e.g. "Creatives open this Pop-up". */
  title: string;
  /** What happens to them, or what to do first; it leads into the names, so it ends with a colon. */
  description: string;
  /** The linked items, named in the order given. */
  names: readonly string[];
  className?: string;
}

/**
 * Names the items that depend on what a dialog is about to change, such as the creatives that open a
 * survey being archived or a Pop-up being deleted: a warning with what links them, what happens to them
 * (or what to do first), then their names as one list. Renders nothing without names.
 */
export const LinkedItemsAlert = ({
  title,
  description,
  names,
  className,
}: Readonly<LinkedItemsAlertProps>) => {
  const { i18n } = useTranslation();
  if (names.length === 0) return null;
  const list = new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(names);
  return (
    <Alert variant="warning" alertRole="status" className={className}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="whitespace-normal">
        {description} <span className="font-medium">{list}</span>
      </AlertDescription>
    </Alert>
  );
};
