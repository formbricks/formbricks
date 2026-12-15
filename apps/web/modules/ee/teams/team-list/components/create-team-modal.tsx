"use client";

import { UsersIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { createTeam } from "@/modules/ee/teams/team-list/lib/api-client";
import { TEAM_NAME_MAX } from "@/modules/ee/teams/team-list/types/team";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";

interface CreateTeamModalProps {
  readonly open: boolean;
  readonly setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly organizationId: string;
  readonly onCreate?: (teamId: string) => void;
}

export const CreateTeamModal = ({ open, setOpen, organizationId, onCreate }: CreateTeamModalProps) => {
  const [teamName, setTeamName] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const { t } = useTranslation();
  const router = useRouter();

  const handleTeamCreation = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    const name = teamName.trim();
    try {
      const team = await createTeam({ organizationId, body: { name } });
      toast.success(t("workspace.settings.teams.team_created_successfully"));
      if (typeof onCreate === "function") {
        onCreate(team.id);
      }
      router.refresh();
      setOpen(false);
      setTeamName("");
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
    setIsLoading(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <UsersIcon />
          <DialogTitle>{t("workspace.settings.teams.create_new_team")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleTeamCreation} className="gap-y-4 pt-4">
          <DialogBody>
            <div className="grid w-full gap-y-2 pb-4">
              <Label htmlFor="team-name">{t("workspace.settings.teams.team_name")}</Label>
              <Input
                id="team-name"
                name="team-name"
                value={teamName}
                onChange={(e) => {
                  setTeamName(e.target.value);
                }}
                placeholder={t("workspace.settings.teams.enter_team_name")}
                maxLength={TEAM_NAME_MAX}
              />
            </div>
          </DialogBody>

          <DialogFooter>
            <Button
              variant="secondary"
              type="button"
              onClick={() => {
                setOpen(false);
                setTeamName("");
              }}>
              {t("common.cancel")}
            </Button>
            <Button disabled={!teamName || isLoading} loading={isLoading} type="submit">
              {t("workspace.settings.teams.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
