"use client";

import { useQuery } from "@tanstack/react-query";
import { MousePointerClickIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { getCreativeEditPath } from "../../../lib/paths";
import { popupOpenersQuery } from "../../../lib/popup-opener-api";
import { CreativeTypeIcon } from "../../creative-icons";
import { CreativeStatusPill } from "../../creative-status-pill";

/**
 * The creatives that open this Pop-up, on its Settings tab: a press on one always opens it, whatever
 * its Show when or its survey's Recontact options say. With none, a Pop-up that only a creative opens
 * says so; it can still be published.
 */
export const PopupOpeners = ({
  workspaceId,
  popupId,
  opensOnlyFromCreative,
}: Readonly<{ workspaceId: string; popupId: string; opensOnlyFromCreative: boolean }>) => {
  const { t } = useTranslation();
  const { data: openers, error } = useQuery(popupOpenersQuery({ workspaceId, popupId }));

  if (error) {
    return (
      <p className="text-xs text-red-700">
        {getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))}
      </p>
    );
  }
  if (!openers) return null;
  if (openers.length === 0) {
    return opensOnlyFromCreative ? (
      <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
        {t("workspace.creatives.popup.no_creative_opens_it")}
      </p>
    ) : null;
  }

  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2.5">
      <p className="flex items-start gap-2 text-xs text-slate-600">
        <MousePointerClickIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
        {t("workspace.creatives.popup.opened_by_creatives")}
      </p>
      <ul className="space-y-1">
        {openers.map((opener) => (
          <li key={opener.id} className="flex items-center gap-2 text-sm">
            <CreativeTypeIcon type={opener.type} />
            <Link
              href={getCreativeEditPath(workspaceId, opener.id)}
              className="min-w-0 flex-1 truncate text-slate-800 underline-offset-2 hover:underline">
              {opener.name}
            </Link>
            <CreativeStatusPill state={opener.state} />
          </li>
        ))}
      </ul>
    </div>
  );
};
