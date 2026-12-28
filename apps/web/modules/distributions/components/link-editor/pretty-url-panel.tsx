"use client";

import { LinkIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { FieldError, getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { DISTRIBUTION_SLUG_MAX } from "../../lib/limits";

const ERROR_ID = "distribution-slug-error";

interface PrettyUrlPanelProps {
  slug: string;
  onChange: (slug: string) => void;
  error: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  publicDomain: string;
}

/** A readable address for this Link, `/p/{slug}`. Self-hosted only: the page doesn't show it on Cloud. */
export const PrettyUrlPanel = ({
  slug,
  onChange,
  error,
  open,
  onOpenChange,
  publicDomain,
}: Readonly<PrettyUrlPanelProps>) => {
  const { t } = useTranslation();

  return (
    <EditorPanel
      title={t("workspace.surveys.distributions.editor.pretty_url")}
      icon={LinkIcon}
      open={open}
      onOpenChange={onOpenChange}
      attention={error ? "error" : undefined}
      summary={slug ? `/p/${slug}` : t("common.off")}
      description={t("workspace.surveys.distributions.editor.pretty_url_description")}>
      <div className="space-y-2">
        <p className="text-xs text-slate-500">
          {t("workspace.surveys.distributions.editor.pretty_url_help")}
        </p>
        <div
          className={cn(
            "flex items-center overflow-hidden rounded-md border bg-white",
            error ? "border-error" : "border-slate-300"
          )}>
          <span className="shrink-0 border-r border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-600">
            {publicDomain}/p/
          </span>
          <Input
            aria-label={t("workspace.surveys.distributions.editor.pretty_url")}
            {...getFieldErrorAria(ERROR_ID, error)}
            value={slug}
            maxLength={DISTRIBUTION_SLUG_MAX}
            placeholder={t("workspace.surveys.distributions.editor.pretty_url_placeholder")}
            // The characters a slug may hold, as the API checks them.
            onChange={(event) => onChange(event.target.value.toLowerCase().replaceAll(/[^a-z0-9-]/g, ""))}
            className="border-0 bg-white focus-visible:ring-0 focus-visible:ring-offset-0"
          />
        </div>
        <FieldError id={ERROR_ID} message={error} />
      </div>
    </EditorPanel>
  );
};
