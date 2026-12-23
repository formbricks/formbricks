"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, TrashIcon } from "lucide-react";
import { type Ref, useId, useImperativeHandle, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { chartFieldCatalogQuery } from "@/modules/ee/analysis/charts/hooks/chart-field-catalog-query";
import { toEmbeddedFields } from "@/modules/ee/analysis/charts/lib/catalog-embedded-fields";
import { getTranslatedFieldLabel } from "@/modules/ee/analysis/lib/schema-definition";
import {
  type TDatasetViewerAccessResource,
  dashboardAccessQueryKeys,
  getDatasetViewerAccess,
  replaceDatasetViewerAccess,
} from "@/modules/ee/dashboard-access/lib/api-client";
import {
  type TViewerAccessJoin,
  VIEWER_ACCESS_EMBEDDED_PREFIX,
  VIEWER_ACCESS_MAX_CONDITIONS,
  VIEWER_ACCESS_RECORD_FIELDS,
  findRepeatedViewerConditions,
  getEmbeddedKeyWarning,
  getViewerAccessEmbeddedKey,
} from "@/modules/ee/dashboard-access/lib/viewer-access-fields";
import { listMemberAttributeKeys } from "@/modules/ee/member-attributes/lib/api-client";
import { memberAttributeKeys } from "@/modules/ee/member-attributes/lib/query";
import { Alert } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { Muted } from "@/modules/ui/components/typography";

/** The Email attribute in the attribute picker: conditions store it as `attributeKeyId: null`. */
const EMAIL_VALUE = "__email__";
/** The "Embedded data" choice in the field picker; the key is typed next to it. */
const EMBEDDED_VALUE = "__embedded__";

type TDraftCondition = { id: string; field: string; attributeKeyId: string | null };
type TRule = { join: TViewerAccessJoin; conditions: TDraftCondition[] };
/**
 * `basedOn` is the dataset version the edit started from, kept with the edit: a background refetch after
 * someone else's save must not move it forward, or the stale edit would pass the server's version check.
 * `original` is the rule at that version: an edit brought back to it is no edit at all.
 */
type TDraft = TRule & { basedOn: string; original: TRule };

const toDraft = (access: TDatasetViewerAccessResource): TDraft => {
  const rule: TRule = {
    join: access.join,
    conditions: access.conditions.map(({ field, attributeKeyId }, index) => ({
      id: `${index}`,
      field,
      attributeKeyId,
    })),
  };
  return { ...rule, basedOn: access.updatedAt, original: rule };
};

const sameDraft = (a: TRule, b: TRule) =>
  a.join === b.join &&
  a.conditions.length === b.conditions.length &&
  a.conditions.every(
    (condition, index) =>
      condition.field === b.conditions[index].field &&
      condition.attributeKeyId === b.conditions[index].attributeKeyId
  );

/** What the dataset settings dialog asks of the section when its Save is pressed. */
export type TDashboardViewerAccessHandle = {
  /** Why the edit cannot be saved, to show before anything is written; `null` when it can. */
  validate: () => string | null;
  /** Saves the edit, if any. `false` when it failed; the section has already said why. */
  save: () => Promise<boolean>;
};

interface DashboardViewerAccessSectionProps {
  datasetId: string;
  workspaceId?: string;
  organizationId: string;
  /** Owners and Managers, decided on the server. */
  canEdit: boolean;
  /** The dialog's Save validates and saves the edit through this; the section has no Save of its own. */
  ref?: Ref<TDashboardViewerAccessHandle>;
}

/**
 * "Dashboard Viewer access" in a Feedback Dataset's settings (ENG-7476): the conditions a record must meet
 * for a Dashboard Viewer to see it. Saved with the dialog's Save (`ref`), with the dataset's version, so a
 * concurrent change is reported instead of overwritten.
 */
export const DashboardViewerAccessSection = ({
  datasetId,
  workspaceId,
  organizationId,
  canEdit,
  ref,
}: Readonly<DashboardViewerAccessSectionProps>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const sectionId = useId();

  const accessQuery = useQuery({
    queryKey: dashboardAccessQueryKeys.dataset(datasetId),
    queryFn: ({ signal }) => getDatasetViewerAccess(datasetId, signal),
  });
  const keysQuery = useQuery({
    queryKey: memberAttributeKeys.keys(organizationId),
    queryFn: ({ signal }) => listMemberAttributeKeys(organizationId, signal),
  });

  // The edit in progress; `null` while it matches what the server holds.
  const [draft, setDraft] = useState<TDraft | null>(null);
  const saved = useMemo(() => (accessQuery.data ? toDraft(accessQuery.data) : null), [accessQuery.data]);
  const current = draft ?? saved;
  const isDirty = draft !== null && saved !== null && !sameDraft(draft, saved);
  const hasEmbeddedCondition = current?.conditions.some(
    ({ field }) => getViewerAccessEmbeddedKey(field) !== null
  );
  const { data: knownKeys } = useQuery({
    ...chartFieldCatalogQuery(workspaceId ?? "", datasetId, Boolean(workspaceId && hasEmbeddedCondition)),
    select: ({ fields }) => toEmbeddedFields(fields).map(({ key }) => key),
  });

  const save = useMutation({
    mutationFn: (value: TDraft) =>
      replaceDatasetViewerAccess(datasetId, {
        join: value.join,
        conditions: value.conditions.map(({ field, attributeKeyId }) => ({ field, attributeKeyId })),
        expectedUpdatedAt: value.basedOn,
      }),
    // The dialog reports success for the whole save; only failures are said here.
    onSuccess: (data) => {
      queryClient.setQueryData(dashboardAccessQueryKeys.dataset(datasetId), data);
      setDraft(null);
    },
    onError: (error) => {
      if (error instanceof V3ApiError && error.status === 409) {
        toast.error(t("workspace.settings.feedback_directories.dashboard_viewer_access_conflict"));
        setDraft(null);
        void queryClient.invalidateQueries({ queryKey: dashboardAccessQueryKeys.dataset(datasetId) });
        return;
      }
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    },
  });

  const repeatedIds = new Set(
    findRepeatedViewerConditions(current?.conditions ?? []).map((index) => current?.conditions[index].id)
  );
  const hasEmptyEmbeddedKey =
    current?.conditions.some(({ field }) => (getViewerAccessEmbeddedKey(field) ?? "x").trim().length === 0) ??
    false;

  useImperativeHandle(
    ref,
    () => ({
      validate: () => {
        if (!isDirty) return null;
        if (hasEmptyEmbeddedKey) {
          return t("workspace.settings.feedback_directories.dashboard_viewer_access_embedded_key_required");
        }
        if (repeatedIds.size > 0) {
          return t("workspace.settings.feedback_directories.dashboard_viewer_access_repeated");
        }
        return null;
      },
      save: async () => {
        if (!isDirty || !draft) return true;
        try {
          await save.mutateAsync(draft);
          return true;
        } catch {
          return false;
        }
      },
    }),
    [isDirty, draft, hasEmptyEmbeddedKey, repeatedIds.size, save, t]
  );

  if (accessQuery.isError) return null;

  // An edit undone back to the rule it started from is dropped, so a later refetch of someone else's
  // change shows that change instead of making Save send the stale version.
  const update = (next: TDraft) => setDraft(sameDraft(next, next.original) ? null : next);
  const updateCondition = (id: string, change: Partial<TDraftCondition>) => {
    if (!current) return;
    update({
      ...current,
      conditions: current.conditions.map((condition) =>
        condition.id === id ? { ...condition, ...change } : condition
      ),
    });
  };
  const addCondition = () => {
    if (!current) return;
    update({
      ...current,
      conditions: [
        ...current.conditions,
        { id: `new-${Date.now()}`, field: "FeedbackRecords.sourceName", attributeKeyId: null },
      ],
    });
  };
  const removeCondition = (id: string) => {
    if (!current) return;
    update({ ...current, conditions: current.conditions.filter((condition) => condition.id !== id) });
  };

  const disabled = !canEdit || save.isPending || !current;

  return (
    <div className="space-y-3" aria-labelledby={`${sectionId}-title`}>
      <div className="space-y-1">
        <Label id={`${sectionId}-title`}>
          {t("workspace.settings.feedback_directories.dashboard_viewer_access")}
        </Label>
        <Muted className="block text-xs text-slate-500">
          {t("workspace.settings.feedback_directories.dashboard_viewer_access_description")}
        </Muted>
        {current?.conditions.length === 0 && (
          <Muted className="block text-slate-500">
            {t("workspace.settings.feedback_directories.dashboard_viewer_access_no_conditions")}
          </Muted>
        )}
      </div>

      {current && current.conditions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          <span>{t("workspace.settings.feedback_directories.dashboard_viewer_access_show_when")}</span>
          <Select
            value={current.join}
            onValueChange={(value) => update({ ...current, join: value as TViewerAccessJoin })}
            disabled={disabled}>
            <SelectTrigger
              className="h-8 w-auto bg-white"
              aria-label={t("workspace.settings.feedback_directories.dashboard_viewer_access_join_label")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                {t("workspace.settings.feedback_directories.dashboard_viewer_access_join_all")}
              </SelectItem>
              <SelectItem value="any">
                {t("workspace.settings.feedback_directories.dashboard_viewer_access_join_any")}
              </SelectItem>
            </SelectContent>
          </Select>
          <span>
            {t("workspace.settings.feedback_directories.dashboard_viewer_access_of_these_are_true")}
          </span>
        </div>
      )}

      <ul className="space-y-2">
        {current?.conditions.map((condition) => {
          const embeddedKey = getViewerAccessEmbeddedKey(condition.field);
          const warning = getEmbeddedKeyWarning(embeddedKey, knownKeys);
          const warningId = `${sectionId}-embedded-key-${condition.id}`;
          return (
            <li key={condition.id} className="flex flex-wrap items-center gap-2">
              <Select
                value={embeddedKey === null ? condition.field : EMBEDDED_VALUE}
                onValueChange={(value) =>
                  updateCondition(condition.id, {
                    field: value === EMBEDDED_VALUE ? VIEWER_ACCESS_EMBEDDED_PREFIX : value,
                  })
                }
                disabled={disabled}>
                <SelectTrigger
                  className="h-9 w-44 bg-white"
                  aria-label={t(
                    "workspace.settings.feedback_directories.dashboard_viewer_access_dataset_field"
                  )}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.keys(VIEWER_ACCESS_RECORD_FIELDS).map((field) => (
                    <SelectItem key={field} value={field}>
                      {getTranslatedFieldLabel(field, t)}
                    </SelectItem>
                  ))}
                  <SelectItem value={EMBEDDED_VALUE}>
                    {t("workspace.settings.feedback_directories.dashboard_viewer_access_embedded_data")}
                  </SelectItem>
                </SelectContent>
              </Select>
              {embeddedKey !== null && (
                <Input
                  className="h-9 w-36"
                  value={embeddedKey}
                  aria-describedby={warning ? warningId : undefined}
                  maxLength={255}
                  onChange={(event) =>
                    updateCondition(condition.id, {
                      field: `${VIEWER_ACCESS_EMBEDDED_PREFIX}${event.target.value}`,
                    })
                  }
                  placeholder={t(
                    "workspace.settings.feedback_directories.dashboard_viewer_access_embedded_key"
                  )}
                  aria-label={t(
                    "workspace.settings.feedback_directories.dashboard_viewer_access_embedded_key"
                  )}
                  disabled={disabled}
                />
              )}
              <span className="text-sm text-slate-500">
                {t("workspace.settings.feedback_directories.dashboard_viewer_access_equals")}
              </span>
              <Select
                value={condition.attributeKeyId ?? EMAIL_VALUE}
                onValueChange={(value) =>
                  updateCondition(condition.id, { attributeKeyId: value === EMAIL_VALUE ? null : value })
                }
                disabled={disabled}>
                <SelectTrigger
                  className="h-9 w-56 bg-white"
                  aria-label={t(
                    "workspace.settings.feedback_directories.dashboard_viewer_access_member_attribute"
                  )}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={EMAIL_VALUE}>
                    {t("workspace.settings.feedback_directories.dashboard_viewer_access_viewer_attribute", {
                      attribute: t("common.email"),
                    })}
                  </SelectItem>
                  {(keysQuery.data ?? []).map((key) => (
                    <SelectItem key={key.id} value={key.id}>
                      {t("workspace.settings.feedback_directories.dashboard_viewer_access_viewer_attribute", {
                        attribute: key.label,
                      })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {canEdit && (
                <TooltipRenderer
                  tooltipContent={t(
                    "workspace.settings.feedback_directories.dashboard_viewer_access_remove"
                  )}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeCondition(condition.id)}
                    disabled={disabled}
                    aria-label={t("workspace.settings.feedback_directories.dashboard_viewer_access_remove")}>
                    <TrashIcon className="size-4" />
                  </Button>
                </TooltipRenderer>
              )}
              {warning && (
                <Alert
                  id={warningId}
                  variant="warning"
                  size="small"
                  alertRole="status"
                  className="wrap-anywhere">
                  {warning.suggestion
                    ? t("workspace.settings.feedback_directories.dashboard_viewer_access_embedded_key_case", {
                        suggestion: warning.suggestion,
                      })
                    : t(
                        "workspace.settings.feedback_directories.dashboard_viewer_access_embedded_key_unknown"
                      )}
                </Alert>
              )}
              {repeatedIds.has(condition.id) && (
                <Muted className="block w-full text-amber-700">
                  {t("workspace.settings.feedback_directories.dashboard_viewer_access_repeated_row")}
                </Muted>
              )}
            </li>
          );
        })}
      </ul>

      {canEdit && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={addCondition}
            disabled={disabled || (current?.conditions.length ?? 0) >= VIEWER_ACCESS_MAX_CONDITIONS}>
            <PlusIcon className="size-4" />
            {t("workspace.settings.feedback_directories.dashboard_viewer_access_add_condition")}
          </Button>
        </div>
      )}
    </div>
  );
};
