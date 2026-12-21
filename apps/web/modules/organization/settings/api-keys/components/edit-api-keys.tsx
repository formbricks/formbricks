"use client";

import type { TFunction } from "i18next";
import { FilesIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { ApiKeyPermission } from "@formbricks/database/prisma-browser";
import { TOrganizationAccess } from "@formbricks/types/api-key";
import { TUserLocale } from "@formbricks/types/user";
import type { TApiKeyResource } from "@/app/api/internal/api-keys/serializers";
import { timeSince } from "@/lib/time";
import { formatDateTimeForDisplay } from "@/lib/utils/datetime";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { ViewPermissionModal } from "@/modules/organization/settings/api-keys/components/view-permission-modal";
import {
  TApiKeyUpdateInput,
  TOrganizationWorkspace,
} from "@/modules/organization/settings/api-keys/types/api-keys";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import { SettingsTable, type TSettingsTableColumn } from "@/modules/ui/components/settings-table";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useApiKeys, useCreateApiKey, useDeleteApiKey, useUpdateApiKey } from "../hooks/use-api-keys";
import { AddApiKeyModal } from "./add-api-key-modal";

/** A stored key, plus the plaintext value the create response returns once and only once. */
type TApiKeyRow = TApiKeyResource & { actualKey?: string };

const ApiKeyDisplay = ({ apiKey }: Readonly<{ apiKey: string }>) => {
  const { t } = useTranslation();
  const copyToClipboard = async () => {
    try {
      await navigator.clipboard.writeText(apiKey);
      toast.success(t("workspace.api_keys.api_key_copied_to_clipboard"));
    } catch {
      toast.error(t("workspace.api_keys.unable_to_copy_api_key"));
    }
  };

  if (!apiKey) {
    return <span className="italic">{t("workspace.api_keys.secret")}</span>;
  }

  return (
    <div className="flex items-center justify-between gap-2">
      {/* `api-key-value` is load-bearing: `playwright/lib/utils.ts` reads the freshly created key from it,
          and eight API specs depend on that key for their bearer token. */}
      <span className="break-all whitespace-pre-line" data-testid="api-key-value">
        {apiKey}
      </span>
      <div className="copyApiKeyIcon shrink-0">
        <FilesIcon
          className="size-4 cursor-pointer"
          onClick={(e) => {
            // Stops the click reaching the row, which would open the permissions modal. The column is
            // deliberately not `stopRowClick`: clicking the key *text* has always opened the modal, and
            // only the copy affordance is an exception.
            e.stopPropagation();
            void copyToClipboard();
          }}
          data-testid="copy-button"
        />
      </div>
    </div>
  );
};

/**
 * Who created the key. A creator who has left the organization keeps their name with a badge: the key still
 * works, and that is the case an admin reviewing keys after offboarding is looking for. An unknown creator
 * (a migrated legacy key, or a deleted account) shows a dash, like the other lists' creator columns.
 */
const ApiKeyCreator = ({ creator }: Readonly<{ creator: TApiKeyResource["creator"] }>) => {
  const { t } = useTranslation();
  if (!creator) return <span className="text-slate-500">—</span>;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="ph-no-capture break-words">{creator.name}</span>
      {!creator.isMember && (
        <Badge
          text={t("workspace.api_keys.former_member")}
          type="gray"
          size="tiny"
          className="whitespace-nowrap"
        />
      )}
    </div>
  );
};

/** Relative time, with the exact time on hover; "Never" for a key that has not authenticated a request. */
const ApiKeyLastUsed = ({
  lastUsedAt,
  locale,
}: Readonly<{ lastUsedAt: string | null; locale: TUserLocale }>) => {
  const { t } = useTranslation();
  if (!lastUsedAt) return <span className="text-slate-500">{t("workspace.api_keys.never_used")}</span>;
  return (
    <TooltipRenderer tooltipContent={formatDateTimeForDisplay(new Date(lastUsedAt), locale)} focusableTrigger>
      <span>{timeSince(lastUsedAt, locale)}</span>
    </TooltipRenderer>
  );
};

/**
 * Exported so `loading.tsx` renders its skeleton from the same column array. That is the whole point of
 * the factory: the old skeleton hand-rolled the header and had drifted to **three** columns against the
 * table's four, which no test could catch.
 *
 * Defined at module level rather than inside the component: an inline `cell` that returns JSX reads as a
 * nested component definition to Sonar (typescript:S6478).
 */
export const getApiKeyColumns = ({
  t,
  locale,
  onDelete,
}: Readonly<{
  t: TFunction;
  locale: TUserLocale;
  onDelete: (event: React.MouseEvent, apiKey: TApiKeyRow) => void;
}>): TSettingsTableColumn<TApiKeyRow>[] => [
  {
    id: "label",
    header: t("common.label"),
    headerClassName: "w-[22%]",
    cellClassName: "font-semibold",
    skeletonWidth: "w-32",
    cell: (apiKey) => apiKey.label,
  },
  {
    id: "apiKey",
    header: t("workspace.api_keys.api_key"),
    headerClassName: "w-[14%]",
    // Replaces `hidden sm:block`, which would have restored a `<td>` to `display: block` and dropped it
    // out of the table's column layout. `hideBelow` uses `table-cell` for exactly that reason.
    hideBelow: "sm",
    skeletonWidth: "w-64",
    cell: (apiKey) => <ApiKeyDisplay apiKey={apiKey.actualKey ?? ""} />,
  },
  {
    id: "createdBy",
    header: t("common.created_by"),
    headerClassName: "w-[26%]",
    hideBelow: "md",
    skeletonWidth: "w-24",
    cell: (apiKey) => <ApiKeyCreator creator={apiKey.creator} />,
  },
  {
    id: "createdAt",
    header: t("common.created_at"),
    headerClassName: "w-[14%]",
    cellClassName: "whitespace-nowrap",
    skeletonWidth: "w-20",
    cell: (apiKey) => timeSince(apiKey.createdAt, locale),
  },
  {
    id: "lastUsedAt",
    header: t("workspace.api_keys.last_used"),
    headerClassName: "w-[16%]",
    cellClassName: "whitespace-nowrap",
    skeletonWidth: "w-20",
    cell: (apiKey) => <ApiKeyLastUsed lastUsedAt={apiKey.lastUsedAt} locale={locale} />,
  },
  {
    id: "actions",
    header: null,
    srLabel: t("common.actions"),
    headerClassName: "w-[8%]",
    stopRowClick: true,
    skeletonWidth: "w-8",
    // The flex goes on a wrapper inside the cell, never on `cellClassName`: that class lands on the `<td>`
    // itself, and `display: flex` there stops it being a table-cell — which silently kills the shared
    // `align-middle` (`vertical-align` applies only to inline-level and table-cell boxes) and makes the
    // browser wrap the cell in an anonymous table-cell that defaults to baseline alignment. The button
    // would sit high in the row instead of centred. Same reasoning as `hideBelow` above.
    cell: (apiKey) => (
      <div className="flex justify-end">
        <TooltipRenderer
          tooltipContent={t("common.delete_what", { deleteWhat: t("workspace.api_keys.api_key") })}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("common.delete_what", { deleteWhat: t("workspace.api_keys.api_key") })}
            onClick={(event) => onDelete(event, apiKey)}>
            <TrashIcon />
          </Button>
        </TooltipRenderer>
      </div>
    ),
  },
];

interface EditAPIKeysProps {
  organizationId: string;
  locale: TUserLocale;
  workspaces: TOrganizationWorkspace[];
  isFormbricksCloud: boolean;
  canGrantOrganizationWriteAccess: boolean;
}

export const EditAPIKeys = ({
  organizationId,
  locale,
  workspaces,
  isFormbricksCloud,
  canGrantOrganizationWriteAccess,
}: Readonly<EditAPIKeysProps>) => {
  const { t } = useTranslation();
  const [isAddAPIKeyModalOpen, setIsAddAPIKeyModalOpen] = useState(false);
  const [isDeleteKeyModalOpen, setIsDeleteKeyModalOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<TApiKeyResource | null>(null);
  const [viewPermissionsOpen, setViewPermissionsOpen] = useState(false);
  // The plaintext of keys minted in this visit, by id. Shown until the page is left; kept out of the query
  // cache so it never outlives this view or reaches anything that reads the cache.
  const [revealedKeys, setRevealedKeys] = useState<Record<string, string>>({});

  const { data: apiKeys = [] } = useApiKeys(organizationId);
  const createApiKey = useCreateApiKey(organizationId);
  const updateApiKey = useUpdateApiKey(organizationId);
  const deleteApiKey = useDeleteApiKey(organizationId);

  const rows: TApiKeyRow[] = apiKeys.map((apiKey) => ({ ...apiKey, actualKey: revealedKeys[apiKey.id] }));

  const handleOpenDeleteKeyModal = (e: React.MouseEvent, apiKey: TApiKeyResource) => {
    e.preventDefault();
    setActiveKey(apiKey);
    setIsDeleteKeyModalOpen(true);
  };

  const handleDeleteKey = async () => {
    if (!activeKey) return;
    try {
      await deleteApiKey.mutateAsync(activeKey.id);
      toast.success(t("workspace.api_keys.api_key_deleted"));
    } catch {
      toast.error(t("workspace.api_keys.unable_to_delete_api_key"));
    } finally {
      setIsDeleteKeyModalOpen(false);
    }
  };

  const handleAddAPIKey = async (data: {
    label: string;
    workspacePermissions: Array<{
      permission: ApiKeyPermission;
      workspaceId: string;
    }>;
    organizationAccess: TOrganizationAccess;
  }): Promise<void> => {
    try {
      const created = await createApiKey.mutateAsync({
        label: data.label,
        workspacePermissions: data.workspacePermissions,
        organizationAccess: data.organizationAccess,
      });
      setRevealedKeys((revealed) => ({ ...revealed, [created.id]: created.apiKey }));
      toast.success(t("workspace.api_keys.api_key_created"));
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }

    setIsAddAPIKeyModalOpen(false);
  };

  const handleUpdateAPIKey = async (data: TApiKeyUpdateInput) => {
    if (!activeKey) return;

    try {
      await updateApiKey.mutateAsync({ apiKeyId: activeKey.id, body: { label: data.label } });
      toast.success(t("workspace.api_keys.api_key_updated"));
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }

    setViewPermissionsOpen(false);
  };

  return (
    <>
      {/* Moved above the table, matching every other settings table in this series — and required, since
          a flush card body means the table has to be the last thing in it. The control carries the card's
          gutter itself. */}
      <div className="mb-4 flex justify-end px-4 pt-4">
        <Button
          size="sm"
          onClick={() => {
            setIsAddAPIKeyModalOpen(true);
          }}>
          {t("workspace.settings.api_keys.add_api_key")}
        </Button>
      </div>

      <SettingsTable
        columns={getApiKeyColumns({ t, locale, onDelete: handleOpenDeleteKeyModal })}
        rows={rows}
        getRowId={(apiKey) => apiKey.id}
        emptyMessage={t("workspace.api_keys.no_api_keys_yet")}
        getRowProps={() => ({ "data-testid": "api-key-row" })}
        aria-label={t("common.api_keys")}
        onRowClick={(apiKey) => {
          setActiveKey(apiKey);
          setViewPermissionsOpen(true);
        }}
        getRowLabel={(apiKey) => t("workspace.api_keys.view_permissions_for", { label: apiKey.label })}
      />

      <AddApiKeyModal
        open={isAddAPIKeyModalOpen}
        setOpen={setIsAddAPIKeyModalOpen}
        onSubmit={handleAddAPIKey}
        workspaces={workspaces}
        isCreatingAPIKey={createApiKey.isPending}
        isFormbricksCloud={isFormbricksCloud}
        canGrantOrganizationWriteAccess={canGrantOrganizationWriteAccess}
      />
      {activeKey && (
        <ViewPermissionModal
          open={viewPermissionsOpen}
          setOpen={setViewPermissionsOpen}
          onSubmit={handleUpdateAPIKey}
          apiKey={activeKey}
          workspaces={workspaces}
          isUpdating={updateApiKey.isPending}
        />
      )}
      <DeleteDialog
        open={isDeleteKeyModalOpen}
        setOpen={setIsDeleteKeyModalOpen}
        deleteWhat={t("workspace.api_keys.api_key")}
        onDelete={handleDeleteKey}
        isDeleting={deleteApiKey.isPending}
        text={t("workspace.api_keys.delete_api_key_confirmation")}
      />
    </>
  );
};
