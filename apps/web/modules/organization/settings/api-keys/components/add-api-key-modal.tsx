"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { ApiKeyPermission } from "@formbricks/database/prisma-browser";
import { OrganizationAccessType, type TOrganizationAccess } from "@formbricks/types/api-key";
import {
  NO_ORGANIZATION_ACCESS,
  ORGANIZATION_ACCESS_GROUPS,
  type TOrganizationAccessGroup,
  canOfferOrganizationAccessWrite,
  getOrganizationAccessFlags,
  hasOrganizationAccess,
  setOrganizationAccessFlag,
} from "@/modules/organization/settings/api-keys/lib/organization-access-groups";
import { TOrganizationWorkspace } from "@/modules/organization/settings/api-keys/types/api-keys";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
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
import { InputCombobox, TComboboxOption } from "@/modules/ui/components/input-combo-box";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface AddApiKeyModalProps {
  open: boolean;
  setOpen: (v: boolean) => void;
  onSubmit: (data: {
    label: string;
    workspacePermissions: Array<{
      permission: ApiKeyPermission;
      workspaceId: string;
    }>;
    organizationAccess: TOrganizationAccess;
  }) => Promise<void>;
  workspaces: TOrganizationWorkspace[];
  isCreatingAPIKey: boolean;
  isFormbricksCloud: boolean;
  /**
   * Whether the signed-in user clears USER_MANAGEMENT_MINIMUM_ROLE (ENG-3075). A key with
   * organization write access can manage the org's users, teams and workspace-team grants, so the
   * toggle is withheld rather than disabled when the floor is not cleared — `POST /api/internal/api-keys`
   * refuses the same request, and this keeps the form from offering it. Read access is not gated, and
   * neither is Contact directories write.
   */
  canGrantOrganizationWriteAccess: boolean;
}

interface PermissionRecord {
  workspaceId: string;
  permission: ApiKeyPermission;
  workspaceName: string;
}

export const AddApiKeyModal = ({
  open,
  setOpen,
  onSubmit,
  workspaces,
  isCreatingAPIKey,
  isFormbricksCloud,
  canGrantOrganizationWriteAccess,
}: Readonly<AddApiKeyModalProps>) => {
  const { t } = useTranslation();
  const { register, getValues, handleSubmit, reset, watch } = useForm<{ label: string }>();
  const apiKeyLabel = watch("label");
  const [selectedOrganizationAccess, setSelectedOrganizationAccess] =
    useState<TOrganizationAccess>(NO_ORGANIZATION_ACCESS);
  const organizationAccessLabels: Record<TOrganizationAccessGroup, string> = {
    accessControl: t("workspace.api_keys.organization_access_access_control"),
    contactDirectories: t("workspace.api_keys.organization_access_contact_directories"),
    knowledgeGraphs: t("workspace.api_keys.organization_access_knowledge_graphs"),
  };

  const getInitialPermissions = (): Record<string, PermissionRecord> => {
    if (workspaces.length > 0) {
      return {
        "permission-0": {
          workspaceId: workspaces[0].id,
          permission: ApiKeyPermission.read,
          workspaceName: workspaces[0].name,
        },
      };
    }
    return {};
  };

  // Initialize with one permission by default
  const [selectedPermissions, setSelectedPermissions] = useState<Record<string, PermissionRecord>>({});

  const workspaceOptions: TComboboxOption[] = workspaces.map((workspace) => ({
    value: workspace.id,
    label: workspace.name,
  }));

  const permissionOptions: TComboboxOption[] = [
    { value: ApiKeyPermission.read, label: t("workspace.api_keys.permission_read") },
    { value: ApiKeyPermission.write, label: t("workspace.api_keys.permission_write") },
    { value: ApiKeyPermission.manage, label: t("workspace.api_keys.permission_manage") },
  ];

  const removePermission = (index: number) => {
    const updatedPermissions = { ...selectedPermissions };
    delete updatedPermissions[`permission-${index}`];
    setSelectedPermissions(updatedPermissions);
  };

  const addPermission = () => {
    const newIndex = Object.keys(selectedPermissions).length;
    const initialPermission = getInitialPermissions()["permission-0"];
    if (initialPermission) {
      setSelectedPermissions({
        ...selectedPermissions,
        [`permission-${newIndex}`]: initialPermission,
      });
    }
  };

  const updatePermission = (key: string, field: string, value: string) => {
    setSelectedPermissions({
      ...selectedPermissions,
      [key]: {
        ...selectedPermissions[key],
        [field]: value,
      },
    });
  };

  // Update workspace selection
  const updateWorkspaceSelection = (key: string, workspaceId: string) => {
    const workspace = workspaces.find((p) => p.id === workspaceId);
    if (workspace) {
      setSelectedPermissions({
        ...selectedPermissions,
        [key]: {
          ...selectedPermissions[key],
          workspaceId,
          workspaceName: workspace.name,
        },
      });
    }
  };

  const checkForDuplicatePermissions = () => {
    const permissions = Object.values(selectedPermissions);
    const uniquePermissions = new Set(permissions.map((p) => p.workspaceId));
    return uniquePermissions.size !== permissions.length;
  };

  const submitAPIKey = async () => {
    const data = getValues();

    if (checkForDuplicatePermissions()) {
      toast.error(t("workspace.api_keys.duplicate_access"));
      return;
    }

    // Convert permissions to the format expected by the API
    const workspacePermissions = Object.values(selectedPermissions).map((permission) => ({
      permission: permission.permission,
      workspaceId: permission.workspaceId,
    }));

    await onSubmit({
      label: data.label,
      workspacePermissions,
      organizationAccess: selectedOrganizationAccess,
    });

    reset();
    setSelectedPermissions({});
    setSelectedOrganizationAccess(NO_ORGANIZATION_ACCESS);
  };

  const isSubmitDisabled = () => {
    // Check if label is empty or only whitespace
    if (!apiKeyLabel?.trim()) {
      return true;
    }

    // Check if at least one workspace permission is set or one organization access toggle is ON
    const hasWorkspaceAccess = Object.keys(selectedPermissions).length > 0;

    // Disable submit if no access rights are granted
    return !(hasWorkspaceAccess || hasOrganizationAccess(selectedOrganizationAccess));
  };

  const setSelectedOrganizationAccessValue = (
    group: TOrganizationAccessGroup,
    flag: OrganizationAccessType,
    value: boolean
  ) => {
    setSelectedOrganizationAccess((previous) => setOrganizationAccessFlag(previous, group, flag, value));
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="px-1">{t("workspace.api_keys.add_api_key")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit(submitAPIKey)} className="contents">
          <DialogBody className="space-y-4 overflow-y-auto px-1 py-4">
            <div className="space-y-2">
              <Label>{t("workspace.api_keys.api_key_label")}</Label>
              <Input
                placeholder="e.g. GitHub, PostHog, Slack"
                maxLength={255}
                // A label is new each time: the browser's list of past entries only covers the field.
                autoComplete="off"
                {...register("label", { required: true, validate: (value) => value.trim() !== "" })}
              />
            </div>

            <div className="space-y-2">
              <Label>{t("workspace.api_keys.workspace_access")}</Label>
              <p className="text-xs text-slate-500">{t("workspace.api_keys.workspace_access_description")}</p>
              <div className="space-y-2">
                {/* Permission rows */}
                {Object.keys(selectedPermissions).map((key) => {
                  const permissionIndex = parseInt(key.split("-")[1]);
                  const permission = selectedPermissions[key];
                  const removePermissionLabel = t("workspace.api_keys.remove_permission_for", {
                    workspaceName: permission.workspaceName,
                  });
                  return (
                    <div key={key} className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <InputCombobox
                          id={`workspace-select-${permissionIndex}`}
                          aria-label={t("common.workspace")}
                          options={workspaceOptions}
                          value={permission.workspaceId}
                          onChangeValue={(value) => {
                            if (typeof value === "string") updateWorkspaceSelection(key, value);
                          }}
                          showSearch
                          searchPlaceholder={t("common.search")}
                          comboboxClasses="flex-1 min-w-0 w-full"
                          emptyDropdownText={t("workspace.surveys.edit.no_option_found")}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <InputCombobox
                          id={`workspace-permission-select-${permissionIndex}`}
                          aria-label={t("workspace.api_keys.permissions")}
                          options={permissionOptions}
                          value={permission.permission}
                          onChangeValue={(value) => {
                            if (typeof value === "string") updatePermission(key, "permission", value);
                          }}
                          showSearch={false}
                          comboboxClasses="flex-1 min-w-0 w-full"
                        />
                      </div>

                      <TooltipRenderer tooltipContent={removePermissionLabel} align="end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={removePermissionLabel}
                          onClick={() => removePermission(permissionIndex)}>
                          <Trash2Icon />
                        </Button>
                      </TooltipRenderer>
                    </div>
                  );
                })}

                {/* Add permission button */}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={addPermission}
                  id="add_permission__button"
                  data-testid="add_permission__button__test">
                  <PlusIcon />
                  {t("workspace.settings.api_keys.add_permission")}
                </Button>
              </div>
            </div>

            <div className="border-t border-slate-200" />

            <div className="space-y-2">
              <Label>{t("workspace.api_keys.organization_access")}</Label>
              <p className="text-xs text-slate-500">
                {t("workspace.api_keys.organization_access_description")}
              </p>
              {ORGANIZATION_ACCESS_GROUPS.map((group) => {
                const flags = getOrganizationAccessFlags(selectedOrganizationAccess, group);
                return (
                  <fieldset key={group} className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2">
                    <legend className="mb-1 text-sm font-medium text-slate-700">
                      {organizationAccessLabels[group]}
                    </legend>
                    <div className="flex items-center gap-2">
                      <Label htmlFor={`organization-access-${group}-read`}>
                        {t("workspace.api_keys.permission_read")}
                      </Label>
                      <Switch
                        id={`organization-access-${group}-read`}
                        data-testid={`organization-access-${group}-read`}
                        checked={flags.read || flags.write}
                        onCheckedChange={(newVal) =>
                          setSelectedOrganizationAccessValue(group, OrganizationAccessType.Read, newVal)
                        }
                        disabled={flags.write}
                      />
                    </div>
                    {canOfferOrganizationAccessWrite(group, canGrantOrganizationWriteAccess) && (
                      <div className="flex items-center gap-2">
                        {/* Stored as the `write` flag; it covers everything in its area, so it reads as Manage. */}
                        <Label htmlFor={`organization-access-${group}-write`}>
                          {t("workspace.api_keys.permission_manage")}
                        </Label>
                        <Switch
                          id={`organization-access-${group}-write`}
                          data-testid={`organization-access-${group}-write`}
                          checked={flags.write}
                          onCheckedChange={(newVal) =>
                            setSelectedOrganizationAccessValue(group, OrganizationAccessType.Write, newVal)
                          }
                        />
                      </div>
                    )}
                  </fieldset>
                );
              })}
              {isFormbricksCloud && (
                <Alert variant="info" alertRole="status">
                  <AlertDescription>
                    {t("workspace.api_keys.organization_access_cloud_note")}
                  </AlertDescription>
                </Alert>
              )}
            </div>
            <Alert variant="warning" alertRole="status">
              <AlertDescription>{t("workspace.api_keys.api_key_security_warning")}</AlertDescription>
            </Alert>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpen(false);
                reset();
                setSelectedPermissions({});
              }}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={isSubmitDisabled() || isCreatingAPIKey}
              loading={isCreatingAPIKey}>
              {t("workspace.api_keys.add_api_key")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
