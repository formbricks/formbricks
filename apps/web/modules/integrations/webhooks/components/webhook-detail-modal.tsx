"use client";

import { WebhookIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { type TUserLocale } from "@formbricks/types/user";
import { WebhookOverviewTab } from "@/modules/integrations/webhooks/components/webhook-overview-tab";
import { WebhookSettingsTab } from "@/modules/integrations/webhooks/components/webhook-settings-tab";
import type { TWebhookListItem } from "@/modules/integrations/webhooks/types/webhooks";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";

interface WebhookModalProps {
  open: boolean;
  setOpen: (v: boolean) => void;
  webhook: TWebhookListItem;
  surveys: TSurvey[];
  isReadOnly: boolean;
  allowInternalUrls: boolean;
  surveyVisibilityEnabled: boolean;
}

export const WebhookModal = ({
  open,
  setOpen,
  webhook,
  surveys,
  isReadOnly,
  allowInternalUrls,
  surveyVisibilityEnabled,
}: Readonly<WebhookModalProps>) => {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? i18n.language ?? "en-US") as TUserLocale;
  const [activeTab, setActiveTab] = useState(0);

  const tabs = [
    {
      title: t("common.overview"),
      children: (
        <WebhookOverviewTab
          webhook={webhook}
          surveys={surveys}
          locale={locale}
          surveyVisibilityEnabled={surveyVisibilityEnabled}
        />
      ),
    },
    {
      title: t("common.settings"),
      children: (
        <WebhookSettingsTab
          key={webhook.id}
          webhook={webhook}
          surveys={surveys}
          setOpen={setOpen}
          isReadOnly={isReadOnly}
          allowInternalUrls={allowInternalUrls}
          surveyVisibilityEnabled={surveyVisibilityEnabled}
        />
      ),
    },
  ];

  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty name falls back to the generic label too
  const webhookName = webhook.name || t("common.webhook"); // NOSONAR // We want to check for empty strings

  const handleTabClick = (index: number) => {
    setActiveTab(index);
  };

  // Closing returns to the first tab for the next open. Adjusted during render.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setActiveTab(0);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent disableCloseOnOutsideClick>
        <DialogHeader>
          <WebhookIcon />
          <DialogTitle>{webhookName}</DialogTitle> {/* NOSONAR // We want to check for empty strings */}
          <DialogDescription>{webhook.url}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex h-full w-full flex-col">
            <div className="flex w-full items-center justify-center gap-x-2 border-b border-slate-200 px-6">
              {tabs.map((tab, index) => (
                <button
                  key={tab.title}
                  type="button"
                  className={`mr-4 px-1 pb-3 focus:outline-hidden ${
                    activeTab === index
                      ? "border-b-2 border-brand-dark font-semibold text-slate-900"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  onClick={() => handleTabClick(index)}>
                  {tab.title}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto pt-4">{tabs[activeTab].children}</div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
