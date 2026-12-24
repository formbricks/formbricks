"use client";

import { UsersIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import type { TLinkEditorForm } from "../../lib/link-editor-form";

type TAccess = TLinkEditorForm["access"];

/** "Anyone with the link" or "Only people with an invite", as option cards (the survey editor's How to ask). */
export const WhoMayAnswerPanel = ({
  access,
  onChange,
}: Readonly<{ access: TAccess; onChange: (access: TAccess) => void }>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const options: { id: TAccess; title: string; description: string }[] = [
    {
      id: "anyone",
      title: t("workspace.surveys.distributions.editor.access_anyone"),
      description: t("workspace.surveys.distributions.editor.access_anyone_description"),
    },
    {
      id: "invite_only",
      title: t("workspace.surveys.distributions.editor.access_invite_only"),
      description: t("workspace.surveys.distributions.editor.access_invite_only_description"),
    },
  ];

  return (
    <EditorPanel
      title={t("workspace.surveys.distributions.editor.who_may_answer")}
      icon={UsersIcon}
      open={open}
      onOpenChange={setOpen}
      summary={options.find((option) => option.id === access)?.title ?? ""}
      description={t("workspace.surveys.distributions.editor.who_may_answer_description")}>
      <RadioGroup
        value={access}
        onValueChange={(value) => onChange(value as TAccess)}
        className="flex flex-col gap-y-3">
        {options.map((option) => (
          <Label
            key={option.id}
            htmlFor={`access-${option.id}`}
            className={cn(
              "flex w-full cursor-pointer items-center gap-4 rounded-lg border bg-slate-50 p-4",
              option.id === access && "border-brand-dark"
            )}>
            <RadioGroupItem
              value={option.id}
              id={`access-${option.id}`}
              className="aria-checked:border-2 aria-checked:border-brand-dark"
            />
            <span>
              <span className="block font-semibold text-slate-800">{option.title}</span>
              <span className="mt-1 block text-xs font-normal text-slate-600">{option.description}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>
    </EditorPanel>
  );
};
