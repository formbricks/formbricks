"use client";

import { ChevronDownIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { useCreateDistribution } from "../hooks/use-distributions";
import type { TDistribution } from "../lib/api-client";
import { NEW_DISTRIBUTION_TYPES } from "../lib/new-distribution";
import { getDistributionEditPath } from "../lib/paths";
import { DistributionTypeIcon, getDistributionTypeLabel } from "./distribution-type";

/** Adds a distribution: it is made as a Draft at once and opens in its editor, which saves it from there. */
export const NewDistributionMenu = ({
  workspaceId,
  surveyId,
}: Readonly<{ workspaceId: string; surveyId: string }>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const create = useCreateDistribution(surveyId);

  const add = (type: TDistribution["type"]) =>
    create.mutate(
      {
        surveyId,
        body: {
          type,
          name:
            type === "link"
              ? t("workspace.surveys.distributions.editor.untitled_link")
              : getDistributionTypeLabel(type, t),
        },
      },
      {
        onSuccess: (created) => router.push(getDistributionEditPath(workspaceId, surveyId, created.id)),
        onError: (error) =>
          toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))),
      }
    );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" loading={create.isPending}>
          {t("workspace.surveys.distributions.new_distribution")}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {NEW_DISTRIBUTION_TYPES.map((type) => (
          <DropdownMenuItem key={type} onSelect={() => add(type)} icon={<DistributionTypeIcon type={type} />}>
            {getDistributionTypeLabel(type, t)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
