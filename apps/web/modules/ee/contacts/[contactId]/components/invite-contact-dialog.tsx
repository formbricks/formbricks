"use client";

import { CopyIcon, LinkIcon } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { useLinkInviteActions } from "@/modules/distributions/hooks/use-link-invites";
import { getInviteErrorMessage } from "@/modules/distributions/lib/invite-error-message";
import { PublishedLinkSurvey } from "@/modules/ee/contacts/lib/surveys";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface InviteContactDialogProps {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly contactId: string;
  readonly publishedLinkSurveys: PublishedLinkSurvey[];
}

/** Makes an invite for the contact on the Survey link of the picked survey, and copies its link. */
export const InviteContactDialog = ({
  open,
  setOpen,
  contactId,
  publishedLinkSurveys,
}: InviteContactDialogProps) => {
  const { t } = useTranslation();
  const [survey, setSurvey] = useState<PublishedLinkSurvey | undefined>(undefined);
  const [inviteLink, setInviteLink] = useState("");
  const { create } = useLinkInviteActions(survey?.id ?? "");

  // Closing clears the selection and the made link. Adjusted during render.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      setSurvey(undefined);
      setInviteLink("");
    }
  }

  const dismiss = () => {
    if (!create.isPending) setOpen(false);
  };

  const selectSurvey = (surveyId: string) => {
    setSurvey(publishedLinkSurveys.find(({ id }) => id === surveyId));
    setInviteLink("");
  };

  const handleCopy = async () => {
    if (await copyToClipboard(inviteLink)) toast.success(t("common.copied_to_clipboard"));
    else toast.error(t("common.failed_to_copy_to_clipboard"));
  };

  const handleCreate = async () => {
    if (!survey) return;
    try {
      const [{ link }] = await create.mutateAsync({
        surveyId: survey.id,
        distributionId: survey.surveyLinkId,
        invites: [{ contact: { id: contactId } }],
      });
      setInviteLink(link ?? "");
      if (link && (await copyToClipboard(link))) {
        toast.success(t("workspace.surveys.distributions.invites.toast_invite_created_copied"));
      } else {
        toast.success(t("workspace.surveys.distributions.invites.toast_invite_created"));
      }
    } catch (error) {
      toast.error(getInviteErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  const hasSurveys = publishedLinkSurveys.length > 0;

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && dismiss()}>
      <DialogContent>
        <DialogHeader>
          <LinkIcon className="size-4" />
          <DialogTitle>{t("workspace.contacts.invite_to_survey")}</DialogTitle>
          <DialogDescription>{t("workspace.contacts.invite_to_survey_description")}</DialogDescription>
        </DialogHeader>

        <DialogBody>
          <div className="m-1 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="survey-select">{t("common.select_survey")}</Label>
              <Select
                value={survey?.id ?? ""}
                onValueChange={selectSurvey}
                disabled={create.isPending || !hasSurveys}>
                <SelectTrigger id="survey-select">
                  <SelectValue
                    placeholder={
                      hasSurveys
                        ? t("workspace.contacts.select_a_survey")
                        : t("workspace.contacts.no_published_surveys")
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {publishedLinkSurveys.map(({ id, name }) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!hasSurveys && (
                <p className="text-sm text-slate-500">
                  {t("workspace.contacts.no_published_link_surveys_available")}
                </p>
              )}
            </div>

            {inviteLink && (
              <div className="space-y-2">
                <Label htmlFor="invite-link">
                  {t("workspace.surveys.distributions.invites.column_invite_link")}
                </Label>
                <div className="flex gap-2">
                  <Input id="invite-link" value={inviteLink} readOnly className="flex-1 font-mono text-sm" />
                  <Button variant="secondary" onClick={() => void handleCopy()} className="gap-1">
                    <CopyIcon className="size-4" />
                    {t("common.copy")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogBody>

        <DialogFooter>
          <Button variant="secondary" onClick={dismiss} disabled={create.isPending}>
            {inviteLink ? t("common.close") : t("common.cancel")}
          </Button>
          {/* Gone once the invite is made: another click would make the contact a second one. */}
          {!inviteLink && (
            <Button onClick={() => void handleCreate()} disabled={!survey} loading={create.isPending}>
              {t("workspace.surveys.distributions.invites.create_and_copy_link")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
