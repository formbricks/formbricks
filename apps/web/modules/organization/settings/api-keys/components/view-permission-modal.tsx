"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { TApiKeyResource } from "@/app/api/internal/api-keys/serializers";
import { type TOrganizationWorkspace } from "@/modules/ee/teams/team-list/types/workspace";
import {
  ORGANIZATION_ACCESS_GROUPS,
  type TOrganizationAccessGroup,
  getOrganizationAccessFlags,
} from "@/modules/organization/settings/api-keys/lib/organization-access-groups";
import {
  type TApiKeyUpdateInput,
  ZApiKeyUpdateInput,
} from "@/modules/organization/settings/api-keys/types/api-keys";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { DropdownMenu, DropdownMenuTrigger } from "@/modules/ui/components/dropdown-menu";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";

interface ViewPermissionModalProps {
  readonly open: boolean;
  readonly setOpen: (v: boolean) => void;
  readonly onSubmit: (data: TApiKeyUpdateInput) => Promise<void>;
  readonly apiKey: TApiKeyResource;
  readonly workspaces: TOrganizationWorkspace[];
  readonly isUpdating: boolean;
}

export const ViewPermissionModal = ({
  open,
  setOpen,
  onSubmit,
  apiKey,
  workspaces,
  isUpdating,
}: ViewPermissionModalProps) => {
  const { register, getValues, handleSubmit, reset, watch } = useForm<TApiKeyUpdateInput>({
    defaultValues: {
      label: apiKey.label,
    },
    resolver: zodResolver(ZApiKeyUpdateInput),
  });

  useEffect(() => {
    reset({ label: apiKey.label });
  }, [apiKey.label, reset]);

  const apiKeyLabel = watch("label");

  const isSubmitDisabled = () => {
    // Check if label is empty or only whitespace or if the label is the same as the original
    if (!apiKeyLabel?.trim() || apiKeyLabel === apiKey.label) {
      return true;
    }

    return false;
  };

  const { t } = useTranslation();
  const organizationAccess = apiKey.organizationAccess;
  const organizationAccessLabels: Record<TOrganizationAccessGroup, string> = {
    accessControl: t("workspace.api_keys.organization_access_access_control"),
    contactDirectories: t("workspace.api_keys.organization_access_contact_directories"),
    knowledgeGraphs: t("workspace.api_keys.organization_access_knowledge_graphs"),
  };
  const workspacePermissions = apiKey.apiKeyWorkspaces ?? [];

  const getWorkspaceName = (workspaceId: string) => {
    const name = workspaces.find((workspace) => workspace.id === workspaceId)?.name;
    return name ?? `${t("workspace.api_keys.unknown_workspace")} (${workspaceId})`;
  };

  const updateApiKey = async () => {
    const data = getValues();
    await onSubmit(data);
    reset();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{apiKey.label}</DialogTitle>
        </DialogHeader>

        <DialogBody>
          <form onSubmit={handleSubmit(updateApiKey)}>
            <div className="w-full space-y-6">
              <div className="space-y-2">
                <Label>{t("workspace.api_keys.api_key_label")}</Label>
                <Input
                  placeholder="e.g. GitHub, PostHog, Slack"
                  maxLength={255}
                  data-testid="api-key-label"
                  {...register("label", { required: true, validate: (value) => value.trim() !== "" })}
                />
              </div>
              <div className="space-y-2">
                <Label>{t("workspace.api_keys.permissions")}</Label>
                {workspacePermissions.length === 0 && (
                  <div className="text-center text-sm">
                    {t("workspace.api_keys.no_workspace_permissions_found")}
                  </div>
                )}
                <div className="space-y-2">
                  {workspacePermissions.map((permission) => {
                    return (
                      <div key={permission.workspaceId} className="flex items-center gap-2">
                        {/* Workspace dropdown */}
                        <div className="w-1/2">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                className="flex h-10 w-full rounded-md border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-hidden">
                                <span className="flex w-4/5 flex-1">
                                  <span className="w-full truncate text-left">
                                    {getWorkspaceName(permission.workspaceId)}
                                  </span>
                                </span>
                              </button>
                            </DropdownMenuTrigger>
                          </DropdownMenu>
                        </div>

                        {/* Permission level dropdown */}
                        <div className="w-1/2">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                className="flex h-10 w-full rounded-md border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-hidden">
                                <span className="flex w-4/5 flex-1">
                                  <span className="w-full truncate text-left capitalize">
                                    {permission.permission}
                                  </span>
                                </span>
                              </button>
                            </DropdownMenuTrigger>
                          </DropdownMenu>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-4">
                <Label>{t("workspace.api_keys.organization_access")}</Label>
                {ORGANIZATION_ACCESS_GROUPS.map((group) => {
                  const flags = getOrganizationAccessFlags(organizationAccess, group);
                  return (
                    <fieldset key={group} className="mb-2 flex flex-wrap items-center gap-x-6 gap-y-2">
                      <legend className="mb-1 text-sm font-medium text-slate-700">
                        {organizationAccessLabels[group]}
                      </legend>
                      <div className="flex items-center gap-2">
                        <Label
                          htmlFor={`view-organization-access-${group}-read`}
                          className="text-sm font-medium">
                          {t("workspace.api_keys.permission_read")}
                        </Label>
                        <Switch
                          id={`view-organization-access-${group}-read`}
                          disabled={true}
                          data-testid={`organization-access-${group}-read`}
                          checked={flags.read || flags.write}
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <Label
                          htmlFor={`view-organization-access-${group}-write`}
                          className="text-sm font-medium">
                          {t("workspace.api_keys.permission_manage")}
                        </Label>
                        <Switch
                          id={`view-organization-access-${group}-write`}
                          disabled={true}
                          data-testid={`organization-access-${group}-write`}
                          checked={flags.write}
                        />
                      </div>
                    </fieldset>
                  );
                })}
              </div>
            </div>
          </form>
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setOpen(false);
              reset();
            }}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            disabled={isSubmitDisabled() || isUpdating}
            loading={isUpdating}
            onClick={handleSubmit(updateApiKey)}>
            {t("common.update")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
