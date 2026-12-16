"use client";

import { XCircleIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

interface ErrorComponentProps {
  /** Pre-translated title text. If not provided, uses default error title */
  title?: string;
  /** Pre-translated description text. If not provided, uses default error description */
  description?: string;
}

export const ErrorComponent: React.FC<ErrorComponentProps> = ({ title, description }) => {
  const { t } = useTranslation();

  return (
    <div className="rounded-lg bg-red-50 p-4">
      <div className="flex">
        <div className="shrink-0">
          <XCircleIcon className="size-12 text-red-400" aria-hidden="true" />
        </div>
        <div className="ml-3">
          <h3 className="text-sm font-medium text-red-800" data-testid="error-title">
            {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty title falls back to the default */}
            {title || t("common.something_went_wrong")}
          </h3>
          <div className="mt-2 text-sm text-red-700" data-testid="error-description">
            {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty description falls back to the default */}
            <p>{description || t("common.error_boundary_description")}</p>
          </div>
        </div>
      </div>
    </div>
  );
};
