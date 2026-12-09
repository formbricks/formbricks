"use client";

import { useTranslation } from "react-i18next";
import { ContactDirectoryIndicator } from "@/modules/ee/contacts/components/contact-directory-indicator";
import type { TCreateInviteCardProps } from "@/modules/ee/workflows/components/inspector/create-invite-card-props";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import { useWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/components/workflow-email-authoring-context";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Switch } from "@/modules/ui/components/switch";

type TContactChoice = "none" | "id" | "email" | "userId";

/**
 * The Create invite panel's Contact card: how the run finds the contact, and whether an invite is made
 * anyway when none is found. Its footer names the workspace's contact directory, where the contact is
 * looked up, as the Contacts page's indicator does. Without the contacts licence only a contact saved earlier shows, as a
 * warning Enable refuses until it goes (ADR 0076).
 */
export const CreateInviteContactCard = ({
  node,
  isEditable,
  updateConfig,
  recallSource,
  isContactsEnabled,
}: Readonly<Omit<TCreateInviteCardProps, "problemText"> & { isContactsEnabled: boolean }>) => {
  const { t } = useTranslation();
  const contactDirectory = useWorkflowEmailAuthoringContext()?.contactDirectory ?? null;
  const { config } = node;
  if (!isContactsEnabled) {
    if (!config.contact) return null;
    return (
      <Alert variant="warning" size="small">
        <AlertDescription>{t("workspace.workflows.create_invite_contact_not_licensed")}</AlertDescription>
        {isEditable ? (
          <AlertButton onClick={() => updateConfig({ contact: null, onContactNotFound: "reject" })}>
            {t("workspace.workflows.create_invite_remove_contact")}
          </AlertButton>
        ) : null}
      </Alert>
    );
  }
  const contact = config.contact;
  const contactChoice: TContactChoice = contact?.by ?? "none";
  return (
    <InspectorCard
      title={t("workspace.workflows.create_invite_contact")}
      description={t("workspace.workflows.create_invite_contact_description")}
      footer={
        contactDirectory ? (
          <span className="flex items-center gap-2">
            <ContactDirectoryIndicator
              label={t("workspace.contacts.directory_line", { directoryName: contactDirectory.name })}
              href={contactDirectory.settingsHref ?? undefined}
              className="size-6"
            />
            {t("workspace.workflows.create_invite_contact_directory", {
              directoryName: contactDirectory.name,
            })}
          </span>
        ) : undefined
      }>
      <div className="flex items-start gap-2">
        <Select
          value={contactChoice}
          disabled={!isEditable}
          onValueChange={(choice) =>
            updateConfig({
              contact:
                choice === "none"
                  ? null
                  : { by: choice as Exclude<TContactChoice, "none">, value: contact?.value ?? "" },
            })
          }>
          <SelectTrigger
            className="h-10 w-36 shrink-0 bg-white"
            aria-label={t("workspace.workflows.create_invite_contact")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t("workspace.workflows.create_invite_contact_none")}</SelectItem>
            <SelectItem value="id">{t("workspace.workflows.create_invite_contact_id")}</SelectItem>
            <SelectItem value="email">{t("common.email")}</SelectItem>
            <SelectItem value="userId">{t("workspace.workflows.create_invite_contact_user_id")}</SelectItem>
          </SelectContent>
        </Select>
        {contact ? (
          <WorkflowVariableInput
            value={contact.value}
            disabled={!isEditable}
            placeholder={t("workspace.workflows.create_invite_contact_placeholder")}
            aria-label={t("workspace.workflows.create_invite_contact_value")}
            className="min-w-0 flex-1"
            recallSource={recallSource}
            onChange={(value) => updateConfig({ contact: { ...contact, value } })}
          />
        ) : null}
      </div>
      {contact ? (
        <div className="flex items-start justify-between gap-3 rounded-md border border-slate-200 p-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label
              htmlFor={`workflow-invite-anyway-${node.id}`}
              className="text-sm font-medium text-slate-800">
              {t("workspace.workflows.create_invite_contact_anyway")}
            </Label>
            <span className="text-xs text-slate-500">
              {config.onContactNotFound === "createWithoutContact"
                ? t("workspace.workflows.create_invite_contact_anyway_on")
                : t("workspace.workflows.create_invite_contact_anyway_off")}
            </span>
          </div>
          <Switch
            id={`workflow-invite-anyway-${node.id}`}
            checked={config.onContactNotFound === "createWithoutContact"}
            disabled={!isEditable}
            onCheckedChange={(checked) =>
              updateConfig({ onContactNotFound: checked ? "createWithoutContact" : "reject" })
            }
          />
        </div>
      ) : null}
    </InspectorCard>
  );
};
