"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { createId } from "@paralleldrive/cuid2";
import { useRef, useState } from "react";
import { type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  type TEmbeddedDataSource,
  type TEmbeddedDataType,
  ZEmbeddedDataSource,
  ZEmbeddedDataType,
} from "@formbricks/types/embedded-data";
import { toSafeIdentifier } from "@formbricks/types/safe-identifier";
import type { TEmbeddedDataResource } from "@/app/api/internal/embedded-data/serializers";
import { formatDateForDisplay } from "@/lib/utils/datetime";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { DefaultValueInput } from "@/modules/embedded-data/components/default-value-input";
import {
  useCreateEmbeddedData,
  useUpdateEmbeddedData,
} from "@/modules/embedded-data/hooks/use-embedded-data";
import type { TEmbeddedDataWriteResult } from "@/modules/embedded-data/lib/api-client";
import { getEmbeddedDataUsageTotal } from "@/modules/embedded-data/types";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
  FormProvider,
} from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { getDataTypeLabel, getSourceLabel } from "../lib/field-labels";
import {
  describeRowIssues,
  formatDefaultValueDraft,
  getAuthorableSources,
  getDataTypesForSource,
  isLockableSource,
  narrowDataTypeToSource,
  parseDefaultValueDraft,
} from "../lib/library-field";
import { FieldSourceIcon } from "./field-source-icon";
import { FieldSourceIndicator } from "./field-status";

/**
 * Create and edit in one component, because the two dialogs differ only in what is fixed.
 *
 * `key` and `source` are set once — a survey addresses a field's value by a `storageKey` whose shape
 * follows the source, so changing either would point every linked survey at data it can no longer
 * read. Edit therefore renders them as prose rather than as disabled inputs the author would keep
 * trying to type into.
 */

/** Every control's value as the DOM holds it — strings, even where the stored column is not one. */
type TLibraryFieldDraft = {
  name: string;
  key: string;
  description: string;
  source: TEmbeddedDataSource;
  dataType: TEmbeddedDataType;
  defaultValue: string;
  locked: boolean;
};

/**
 * Columns the form does not collect. Real cuid2s because `ZEmbeddedData` checks them as such; they
 * never reach the server, which mints its own.
 */
const CANDIDATE_COLUMNS = { id: createId(), workspaceId: createId(), surveyId: null } as const;

const toCandidateRow = (draft: TLibraryFieldDraft) => ({
  ...CANDIDATE_COLUMNS,
  createdAt: new Date(),
  updatedAt: new Date(),
  key: draft.key,
  name: draft.name,
  description: draft.description.trim() === "" ? null : draft.description,
  source: draft.source,
  dataType: draft.dataType,
  defaultValue: parseDefaultValueDraft(draft.defaultValue, draft.dataType),
  locked: draft.locked,
});

/** The columns this form renders, and can therefore put a schema issue on. */
const DRAFT_COLUMNS: ReadonlySet<string> = new Set([
  "name",
  "key",
  "description",
  "source",
  "dataType",
  "defaultValue",
  "locked",
]);

/**
 * The draft's shape, with every actual rule delegated to `ZEmbeddedData` through
 * {@link describeRowIssues} — the same delegation the survey editor's Embedded Data card makes, so
 * the two forms that author a field cannot drift into disagreeing about what a valid one is.
 */
const getLibraryFieldDraftSchema = (storedKey: string | null) =>
  z
    .object({
      name: z.string(),
      key: z.string(),
      description: z.string(),
      source: ZEmbeddedDataSource,
      dataType: ZEmbeddedDataType,
      defaultValue: z.string(),
      locked: z.boolean(),
    })
    .superRefine((draft, ctx) => {
      for (const issue of describeRowIssues(toCandidateRow(draft), DRAFT_COLUMNS, storedKey)) {
        ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
      }
    });

const toDraft = (field: TEmbeddedDataResource | null): TLibraryFieldDraft => ({
  name: field?.name ?? "",
  key: field?.key ?? "",
  description: field?.description ?? "",
  source: field?.source ?? "ingested",
  dataType: field?.dataType ?? "string",
  defaultValue: formatDefaultValueDraft(field?.defaultValue ?? null),
  locked: field?.locked ?? false,
});

interface LibraryFieldModalProps {
  workspaceId: string;
  /** The field being edited, or null for the create dialog. */
  field: TEmbeddedDataResource | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** App locale — the date default's picker formats against it. */
  locale: string;
}

export const LibraryFieldModal = ({
  workspaceId,
  field,
  open,
  setOpen,
  locale,
}: Readonly<LibraryFieldModalProps>) => {
  const { t } = useTranslation();
  const createField = useCreateEmbeddedData(workspaceId);
  const updateField = useUpdateEmbeddedData(workspaceId);
  const isEdit = field !== null;
  // The dataType change the server refused, held until the author has seen which surveys it touches.
  const [pendingTypeChange, setPendingTypeChange] = useState<{
    draft: TLibraryFieldDraft;
    surveyCount: number;
  } | null>(null);
  // The retry runs outside `handleSubmit`, so `formState.isSubmitting` does not cover it.
  const [isConfirming, setIsConfirming] = useState(false);

  const form = useForm<TLibraryFieldDraft>({
    defaultValues: toDraft(field),
    // Editing keeps the field's own key valid even if that name has since become reserved.
    resolver: zodResolver(getLibraryFieldDraftSchema(field?.key ?? null)),
    mode: "onChange",
  });

  const source = form.watch("source");
  const dataType = form.watch("dataType");
  const { isSubmitting } = form.formState;

  const close = () => {
    setPendingTypeChange(null);
    setOpen(false);
  };

  /**
   * The key writes itself from the name and stops the moment the author edits it — the same rule the
   * contact-attribute dialog uses, and the same `toSafeIdentifier` that decides what a legal key
   * looks like.
   */
  const handleNameChange = (value: string) => {
    const previousAutoKey = toSafeIdentifier(form.getValues("name"));
    const currentKey = form.getValues("key");
    const shouldFollow = currentKey === "" || currentKey === previousAutoKey;

    form.setValue("name", value, { shouldValidate: true, shouldDirty: true });
    if (!isEdit && shouldFollow) {
      form.setValue("key", toSafeIdentifier(value), { shouldValidate: true, shouldDirty: true });
    }
  };

  /**
   * Narrowing on a source switch is reversible, unlike the author retyping the field themselves.
   *
   * `narrowDataTypeToSource` keeps the current type whenever the new source still allows it, so only
   * the narrowing case moves anything — and that case is the one the author did not ask for. Without
   * the snapshot, Passed-in/Date/a default -> Calculated -> back to Passed-in left a Text field with
   * no default: the type was narrowed to `string` on the way out, and coming back `string` is still
   * allowed, so nothing restored it.
   */
  const narrowedAway = useRef<{ dataType: TEmbeddedDataType; defaultValue: string } | null>(null);

  const handleSourceChange = (value: string) => {
    const nextSource = ZEmbeddedDataSource.parse(value);
    form.setValue("source", nextSource, { shouldValidate: true, shouldDirty: true });

    const current = form.getValues("dataType");
    const restored = narrowedAway.current;
    const wanted =
      restored !== null && getDataTypesForSource(nextSource).includes(restored.dataType)
        ? restored.dataType
        : current;
    const narrowed = narrowDataTypeToSource(wanted, nextSource);

    narrowedAway.current =
      narrowed === wanted ? null : { dataType: wanted, defaultValue: form.getValues("defaultValue") };

    handleDataTypeChange(narrowed);
    if (narrowed === restored?.dataType) {
      form.setValue("defaultValue", restored.defaultValue, { shouldValidate: true, shouldDirty: true });
    }
    if (!isLockableSource(nextSource)) {
      form.setValue("locked", false, { shouldValidate: true, shouldDirty: true });
    }
  };

  /**
   * Retyping clears the default. A number typed under `string` is not the same value under `number`,
   * and keeping it would leave the form invalid with an error the author did not cause.
   */
  const handleDataTypeChange = (nextDataType: TEmbeddedDataType) => {
    const changed = nextDataType !== form.getValues("dataType");
    form.setValue("dataType", nextDataType, { shouldValidate: true, shouldDirty: true });
    if (changed) form.setValue("defaultValue", "", { shouldValidate: true, shouldDirty: true });
  };

  const submitWrite = async (
    draft: TLibraryFieldDraft,
    acknowledgeExistingResponses?: boolean
  ): Promise<void> => {
    const candidate = toCandidateRow(draft);
    try {
      const result = isEdit
        ? await updateField.mutateAsync({
            id: field.id,
            body: {
              name: candidate.name,
              description: candidate.description,
              dataType: candidate.dataType,
              defaultValue: candidate.defaultValue,
              locked: candidate.locked,
              acknowledgeExistingResponses,
            },
          })
        : await createField.mutateAsync({
            key: candidate.key,
            name: candidate.name,
            description: candidate.description,
            source: candidate.source,
            dataType: candidate.dataType,
            defaultValue: candidate.defaultValue,
            locked: candidate.locked,
          });
      handleWriteResult(result, draft);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  const handleWriteResult = (result: TEmbeddedDataWriteResult, draft: TLibraryFieldDraft): void => {
    if (result.status === "keyConflict") {
      const message = t("workspace.embedded_data.key_already_exists");
      // An update never sends a key, so this only reaches the create dialog — where the control the
      // author has to change is on screen. The toast is the fallback for the branch that cannot
      // happen, so it can never fail silently.
      if (isEdit) toast.error(message);
      else form.setError("key", { message });
      return;
    }

    // On an update this is the dataType guard: the field's surveys already hold responses that were
    // read as the old type. Nothing is destroyed by going ahead, so the author is shown what it
    // affects and the same edit is re-sent with the acknowledgement.
    if (result.status === "inUse") {
      // Only an edit can be retried with the acknowledgement — there is nothing to acknowledge on a
      // create, and the confirmation below renders only for an existing field. Without this arm a
      // create that ever returned this status would hide the form and show nothing in its place.
      if (!isEdit) {
        toast.error(result.message || t("common.something_went_wrong_please_try_again"));
        return;
      }
      setPendingTypeChange({
        draft,
        surveyCount: getEmbeddedDataUsageTotal(result.usage),
      });
      return;
    }

    toast.success(
      isEdit
        ? t("workspace.embedded_data.field_updated", { name: result.field.name })
        : t("workspace.embedded_data.field_created", { name: result.field.name })
    );
    close();
  };

  const onSubmit: SubmitHandler<TLibraryFieldDraft> = async (draft) => {
    await submitWrite(draft);
  };

  const confirmTypeChange = async () => {
    if (!pendingTypeChange) return;

    setIsConfirming(true);
    try {
      // Left open until the write answers: a success closes the whole dialog through `close()`, and
      // a failure leaves the confirmation where it was, with its toast.
      await submitWrite(pendingTypeChange.draft, true);
    } finally {
      setIsConfirming(false);
    }
  };

  return (
    <>
      <Dialog
        // Hidden rather than unmounted while the type change is confirmed: one dialog on screen at a
        // time, and cancelling the confirmation returns the author to the form exactly as they left it.
        open={open && pendingTypeChange === null}
        onOpenChange={(next) => {
          if (!next) close();
        }}>
        <DialogContent width="narrow">
          <DialogHeader>
            <DialogTitle>
              {isEdit
                ? t("workspace.embedded_data.edit_library_field")
                : t("workspace.embedded_data.new_library_field")}
            </DialogTitle>
            <DialogDescription>
              {isEdit
                ? t("workspace.embedded_data.edit_library_field_description")
                : t("workspace.embedded_data.new_library_field_description")}
            </DialogDescription>
          </DialogHeader>

          <FormProvider {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)}>
              <DialogBody>
                <div className="flex flex-col gap-4">
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field: nameField }) => (
                      <FormItem>
                        <FormLabel>{t("common.name")}</FormLabel>
                        <FormControl>
                          <Input {...nameField} onChange={(event) => handleNameChange(event.target.value)} />
                        </FormControl>
                        <FormError />
                      </FormItem>
                    )}
                  />

                  {isEdit ? (
                    <div className="flex flex-col gap-2">
                      <Label>{t("common.key")}</Label>
                      <code className="text-sm font-medium text-slate-800">{field.key}</code>
                      <p className="text-xs text-slate-500">
                        {t("workspace.embedded_data.key_cannot_be_changed")}
                      </p>
                    </div>
                  ) : (
                    <FormField
                      control={form.control}
                      name="key"
                      render={({ field: keyField }) => (
                        <FormItem>
                          <FormLabel>{t("common.key")}</FormLabel>
                          <FormControl>
                            <Input {...keyField} isInvalid={Boolean(form.formState.errors.key)} />
                          </FormControl>
                          <FormDescription>{t("workspace.embedded_data.key_hint")}</FormDescription>
                          <FormError />
                        </FormItem>
                      )}
                    />
                  )}

                  <FormField
                    control={form.control}
                    name="description"
                    render={({ field: descriptionField }) => (
                      <FormItem>
                        <FormLabel>{`${t("common.description")} (${t("common.optional")})`}</FormLabel>
                        <FormControl>
                          <Input {...descriptionField} />
                        </FormControl>
                        <FormError />
                      </FormItem>
                    )}
                  />

                  {isEdit ? (
                    <div className="flex flex-col gap-2">
                      <Label>{t("workspace.embedded_data.value_source")}</Label>
                      <FieldSourceIndicator source={field.source} />
                      <p className="text-xs text-slate-500">
                        {t("workspace.embedded_data.source_cannot_be_changed")}
                      </p>
                    </div>
                  ) : (
                    <FormField
                      control={form.control}
                      name="source"
                      render={({ field: sourceField }) => (
                        <FormItem>
                          <FormLabel>{t("workspace.embedded_data.value_source")}</FormLabel>
                          <FormControl>
                            <RadioGroup
                              className="grid-cols-2 gap-3"
                              value={sourceField.value}
                              onValueChange={handleSourceChange}
                              aria-label={t("workspace.embedded_data.value_source")}>
                              {getAuthorableSources().map((authorableSource) => (
                                <label
                                  key={authorableSource}
                                  htmlFor={`embedded-data-source-${authorableSource}`}
                                  className="flex cursor-pointer items-center gap-3 rounded-md border border-slate-200 p-3">
                                  <RadioGroupItem
                                    className="shrink-0"
                                    value={authorableSource}
                                    id={`embedded-data-source-${authorableSource}`}
                                  />
                                  <span className="flex items-center gap-2 text-sm font-medium text-slate-800">
                                    <FieldSourceIcon source={authorableSource} />
                                    {getSourceLabel(authorableSource, t)}
                                  </span>
                                </label>
                              ))}
                            </RadioGroup>
                          </FormControl>
                          <FormError />
                        </FormItem>
                      )}
                    />
                  )}

                  {/* Which types a calculated field takes. The list is `ZEmbeddedData`'s answer,
                      read through `getDataTypesForSource` (every type since ENG-6973) — this only
                      names the source the sentence is about. */}
                  {source === "computed" && (
                    <p className="text-xs text-slate-500">
                      {t("workspace.embedded_data.calculated_type_hint")}
                    </p>
                  )}

                  {isLockableSource(source) && (
                    <FormField
                      control={form.control}
                      name="locked"
                      render={({ field: lockedField }) => (
                        <FormItem>
                          <AdvancedOptionToggle
                            htmlId="embedded-data-locked"
                            isChecked={lockedField.value}
                            onToggle={lockedField.onChange}
                            title={t("workspace.embedded_data.locked")}
                            description={t("workspace.embedded_data.locked_description")}
                            customContainerClass="px-0 py-0"
                          />
                          <FormError />
                        </FormItem>
                      )}
                    />
                  )}

                  <div className="grid grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="dataType"
                      render={({ field: dataTypeField }) => (
                        <FormItem>
                          <FormLabel>{t("common.type")}</FormLabel>
                          <FormControl>
                            <Select
                              value={dataTypeField.value}
                              onValueChange={(next) => handleDataTypeChange(ZEmbeddedDataType.parse(next))}>
                              <SelectTrigger className="h-10 w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {getDataTypesForSource(source).map((option) => (
                                  <SelectItem key={option} value={option}>
                                    {getDataTypeLabel(option, t)}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </FormControl>
                          <FormError />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="defaultValue"
                      render={({ field: defaultField }) => (
                        <FormItem>
                          <FormLabel>{t("workspace.embedded_data.default_value")}</FormLabel>
                          <FormControl>
                            <DefaultValueInput
                              dataType={dataType}
                              value={defaultField.value}
                              onChange={defaultField.onChange}
                              locale={locale}
                            />
                          </FormControl>
                          <FormError />
                        </FormItem>
                      )}
                    />
                  </div>
                  {/* Moved off the table (ENG-1860): a date every row repeats is worth one line on
                      the field it belongs to, not a column competing with the values. */}
                  {isEdit && (
                    <p className="text-xs text-slate-500">
                      {`${t("common.created_at")}: ${formatDateForDisplay(new Date(field.createdAt), locale)}`}
                    </p>
                  )}
                </div>
              </DialogBody>

              <DialogFooter className="mt-4">
                <Button type="button" variant="secondary" onClick={close}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" loading={isSubmitting}>
                  {isEdit ? t("common.save") : t("workspace.embedded_data.create_field")}
                </Button>
              </DialogFooter>
            </form>
          </FormProvider>
        </DialogContent>
      </Dialog>

      {pendingTypeChange && field && (
        <ConfirmationModal
          open={true}
          // Dismissal is refused once the retry is in flight. `submitWrite` resolves regardless of
          // this dialog, so a Cancel that only cleared `pendingTypeChange` returned the author to the
          // form while the write went on to succeed, toast and close the dialog under them — the one
          // outcome they had just declined.
          setOpen={(value) => {
            if (value === false && !isConfirming) setPendingTypeChange(null);
          }}
          closeOnOutsideClick={!isConfirming}
          hideCloseButton={isConfirming}
          title={t("workspace.embedded_data.type_change_title", {
            name: field.name,
            from: getDataTypeLabel(field.dataType, t),
            to: getDataTypeLabel(pendingTypeChange.draft.dataType, t),
          })}
          description={t("workspace.embedded_data.type_change_subtitle", {
            count: pendingTypeChange.surveyCount,
          })}
          body={t("workspace.embedded_data.type_change_body", {
            to: getDataTypeLabel(pendingTypeChange.draft.dataType, t),
          })}
          buttonText={t("workspace.embedded_data.change_type")}
          // Nothing is destroyed — the collected values stay exactly as they are — so this is the
          // primary button, not the destructive one this modal defaults to.
          buttonVariant="default"
          buttonLoading={isConfirming}
          onConfirm={confirmTypeChange}
        />
      )}
    </>
  );
};
