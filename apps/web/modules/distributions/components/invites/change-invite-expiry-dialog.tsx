"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { DatePicker } from "@/modules/ui/components/date-picker";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";
import { useLinkInviteActions } from "../../hooks/use-link-invites";
import { getInviteErrorMessage } from "../../lib/invite-error-message";
import { getFirstInviteExpiryDay, getInviteExpiry, getInviteExpiryDay } from "../../lib/invite-expiry";
import type { TSurveyInvite } from "../../lib/invites-api-client";

interface ChangeInviteExpiryDialogProps {
  invite: TSurveyInvite;
  onClose: () => void;
}

/** Move an invite's expiry later or earlier, or remove it, until the invite is completed or revoked (ADR 0092). */
export const ChangeInviteExpiryDialog = ({ invite, onClose }: Readonly<ChangeInviteExpiryDialogProps>) => {
  const { t, i18n } = useTranslation();
  const { changeExpiry } = useLinkInviteActions(invite.surveyId);
  const [day, setDay] = useState<Date | null>(getInviteExpiryDay(invite.expiresAt));

  const dismiss = () => {
    if (!changeExpiry.isPending) onClose();
  };

  const save = () =>
    changeExpiry.mutate(
      { surveyId: invite.surveyId, inviteId: invite.id, expiresAt: getInviteExpiry(day) ?? null },
      {
        onSuccess: () => {
          toast.success(t("workspace.surveys.distributions.invites.toast_expiry_changed"));
          onClose();
        },
        onError: (error) =>
          toast.error(getInviteErrorMessage(error, t("common.something_went_wrong_please_try_again"))),
      }
    );

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent width="narrow">
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.distributions.invites.change_expiry")}</DialogTitle>
          <DialogDescription>
            {t("workspace.surveys.distributions.invites.change_expiry_description")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2">
          <Label htmlFor="invite-expiry">
            {t("workspace.surveys.distributions.invites.expiry_date_optional")}
          </Label>
          <DatePicker
            id="invite-expiry"
            value={day}
            locale={i18n.resolvedLanguage ?? i18n.language ?? "en-US"}
            minDate={getFirstInviteExpiryDay()}
            onChange={setDay}
            onClear={() => setDay(null)}
          />
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={dismiss} disabled={changeExpiry.isPending}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={save} loading={changeExpiry.isPending}>
            {t("workspace.surveys.distributions.invites.change_expiry")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
