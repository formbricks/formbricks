"use client";

import { LinkIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { Input } from "@/modules/ui/components/input";
import { DISTRIBUTION_SLUG_MAX } from "../../lib/limits";

/** A readable address for this Link, `/p/{slug}`. Self-hosted only: the page doesn't show it on Cloud. */
export const PrettyUrlPanel = ({
  slug,
  onChange,
  publicDomain,
}: Readonly<{ slug: string; onChange: (slug: string) => void; publicDomain: string }>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);

  return (
    <EditorPanel
      title={t("workspace.surveys.distributions.editor.pretty_url")}
      icon={LinkIcon}
      open={open}
      onOpenChange={setOpen}
      summary={slug ? `/p/${slug}` : t("common.off")}
      description={t("workspace.surveys.distributions.editor.pretty_url_description")}>
      <div className="flex items-center overflow-hidden rounded-md border border-slate-300 bg-white">
        <span className="shrink-0 border-r border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          {publicDomain}/p/
        </span>
        <Input
          aria-label={t("workspace.surveys.distributions.editor.pretty_url")}
          value={slug}
          maxLength={DISTRIBUTION_SLUG_MAX}
          placeholder={t("workspace.surveys.distributions.editor.pretty_url_placeholder")}
          // The characters a slug may hold, as the API checks them.
          onChange={(event) => onChange(event.target.value.toLowerCase().replaceAll(/[^a-z0-9-]/g, ""))}
          className="border-0 bg-white focus-visible:ring-0 focus-visible:ring-offset-0"
        />
      </div>
      <p className="text-xs text-slate-500">{t("workspace.surveys.distributions.editor.pretty_url_help")}</p>
    </EditorPanel>
  );
};
