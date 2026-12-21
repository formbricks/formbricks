"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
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
      <Alert variant="warning" size="small" alertRole="status">
        <AlertDescription className="whitespace-normal">
          {t("workspace.creatives.popup.no_creative_opens_it")}
        </AlertDescription>
      </Alert>
    ) : null;
  }

  return (
    <Alert variant="info" alertRole="status">
      <AlertTitle className="text-xs font-normal whitespace-normal">
        {t("workspace.creatives.popup.opened_by_creatives")}
      </AlertTitle>
      <AlertDescription>
        <ul className="space-y-1 pt-1.5">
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
      </AlertDescription>
    </Alert>
  );
};
