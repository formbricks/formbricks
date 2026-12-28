"use client";

import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { AppSurveyDetails } from "./app-survey-details";

/**
 * What the Distribute button opens on an app survey, which has no Distributions tab: whether the SDK is
 * connected, when the survey shows, and the SDK guides.
 */
export const AppSurveyDialog = ({
  open,
  setOpen,
}: Readonly<{ open: boolean; setOpen: (open: boolean) => void }>) => {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.summary.in_app.title")}</DialogTitle>
          <DialogDescription>{t("workspace.surveys.summary.in_app.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <AppSurveyDetails />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
