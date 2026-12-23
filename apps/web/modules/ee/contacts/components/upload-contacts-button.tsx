"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpFromLineIcon, BookUserIcon, FileUpIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getDraggedItems, getDroppedFiles, setDropEffect } from "@formbricks/survey-ui/drag-data";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { isSafeIdentifier } from "@formbricks/types/safe-identifier";
import { cn } from "@/lib/cn";
import { loggableError } from "@/lib/utils/loggable-error";
import { isStringMatch } from "@/lib/utils/strings";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { UploadContactsAttributes } from "@/modules/ee/contacts/components/upload-contacts-attribute";
import type { TContactDirectoryMatchingKey } from "@/modules/ee/contacts/directories/types";
import { importContacts } from "@/modules/ee/contacts/lib/api-client";
import { RESERVED_FUTURE_DEFAULT_ATTRIBUTE_SAFE_IDENTIFIER_KEYS_TEXT } from "@/modules/ee/contacts/lib/attribute-key-policy";
import {
  findUnmappableCsvColumns,
  matchCsvColumnsToAttributeKeys,
} from "@/modules/ee/contacts/lib/csv-attribute-mapping";
import { parseContactsCSV } from "@/modules/ee/contacts/lib/parse-contacts-csv";
import { contactQueryKeys } from "@/modules/ee/contacts/lib/query-keys";
import {
  TContactCSVRecords,
  ZContactCSVAttributeMap,
  ZContactCSVRecords,
  getContactCSVUploadSchema,
} from "@/modules/ee/contacts/types/contact";
import { Alert } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { CsvTable } from "@/modules/ui/components/csv-table";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { StylingTabs } from "@/modules/ui/components/styling-tabs";

interface UploadContactsCSVButtonProps {
  readonly workspaceId: string;
  readonly contactAttributeKeys: TContactAttributeKey[];
  /** The workspace directory's matching key: the column every row needs and contacts are matched on. */
  readonly matchingKey: TContactDirectoryMatchingKey;
  /** The directory the upload writes to, shown at the top of the dialog. */
  readonly destination?: { name: string; workspaceNames: string[] } | null;
  readonly disabled?: boolean;
}

/** "Upload to": the directory the rows land in, the workspaces using it and its matching key. */
const UploadDestination = ({
  destination,
  matchingKey,
}: Readonly<{
  destination: UploadContactsCSVButtonProps["destination"];
  matchingKey: TContactDirectoryMatchingKey;
}>) => {
  const { t } = useTranslation();
  if (!destination) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-slate-900">{t("workspace.contacts.upload_to")}</p>
      <div className="flex items-start gap-3 rounded-md border border-slate-200 bg-white p-3">
        <BookUserIcon className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate text-sm font-medium text-slate-900">{destination.name}</p>
          <p className="text-sm text-slate-500">
            {t("workspace.contacts.upload_to_shared_by", {
              workspaceNames: destination.workspaceNames.join(", "),
            })}
            {" · "}
            {t("workspace.contacts.upload_to_matches_by", {
              matchingKey: matchingKey === "userId" ? t("common.user_id") : t("common.email"),
            })}
          </p>
        </div>
      </div>
    </div>
  );
};

export const UploadContactsCSVButton = ({
  workspaceId,
  contactAttributeKeys,
  matchingKey,
  destination,
  disabled = false,
}: UploadContactsCSVButtonProps) => {
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();

  const errorContainerRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [duplicateContactsAction, setDuplicateContactsAction] = useState<"skip" | "update" | "overwrite">(
    "skip"
  );
  const [csvResponse, setCSVResponse] = useState<TContactCSVRecords>([]);
  const [attributeMap, setAttributeMap] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const processCSVFile = (file: File) => {
    if (!file) return;

    // Check file type
    if (!file.type && !file.name.endsWith(".csv")) {
      setError(t("workspace.contacts.upload_contacts_error_invalid_file_type"));
      return;
    }

    if (file.type && file.type !== "text/csv" && !file.type.includes("csv")) {
      setError(t("workspace.contacts.upload_contacts_error_invalid_file_type"));
      return;
    }

    // Max file size check (800KB)
    const maxSizeInBytes = 800 * 1024;
    if (file.size > maxSizeInBytes) {
      setError(t("workspace.contacts.upload_contacts_error_file_too_large"));
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      setError("");
      const csv = e.target?.result as string;

      try {
        const records = parseContactsCSV(csv);

        // Only the file's shape and size here. The matching column is checked on Upload, once columns are
        // mapped: a header like "User ID" or "E-mail" maps to its key there.
        const parsedRecords = ZContactCSVRecords.safeParse(records);
        if (!parsedRecords.success) {
          console.error("Error parsing CSV:", parsedRecords.error);
          setError(parsedRecords.error.issues[0].message);
          return;
        }

        if (!parsedRecords.data.length) {
          setError(t("workspace.contacts.upload_contacts_error_no_valid_contacts"));
          return;
        }

        setCSVResponse(parsedRecords.data);
      } catch (parseError) {
        console.error("Error parsing CSV:", loggableError(parseError));
      }
    };

    reader.readAsText(file);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target?.files?.[0];
    if (file) {
      processCSVFile(file);
    }
  };

  const csvColumns = useMemo(() => {
    if (!csvResponse.length) {
      return [];
    }

    // Extract column names (headers) from the first row
    const headers = Object.keys(csvResponse[0]);

    return headers.map((header) => header.trim());
  }, [csvResponse]);

  // Filter columns to only show those that can be mapped (existing attributes or valid new keys)
  const validCsvColumns = useMemo(() => {
    return csvColumns.filter((column) => {
      // Check if column matches an existing attribute
      const matchesExisting = contactAttributeKeys.some((attrKey) =>
        isStringMatch(column, attrKey.name ?? attrKey.key)
      );
      // If it matches existing or is a valid safe identifier, include it
      return matchesExisting || isSafeIdentifier(column);
    });
  }, [csvColumns, contactAttributeKeys]);

  const resetState = (closeModal?: boolean) => {
    setCSVResponse([]);
    setDuplicateContactsAction("skip");
    setError("");
    setAttributeMap({});
    setLoading(false);

    if (closeModal) {
      setOpen(false);
    }
  };

  const handleUpload = async () => {
    if (!csvResponse.length) {
      return;
    }

    setLoading(true);
    setError("");

    const values = Object.values(attributeMap);

    if (new Set(values).size !== values.length) {
      const valueCount = values.reduce<Record<string, number>>((acc, value) => {
        acc[value] = (acc[value] || 0) + 1;
        return acc;
      }, {});

      const duplicateValues = Object.entries(valueCount)
        .filter(([_, count]) => count > 1)
        .map(([value, _]) => value);

      const duplicateAttributeKeys = Object.entries(attributeMap)
        .filter(([_, value]) => duplicateValues.includes(value))
        .map(([key, _]) => key);

      setError(
        t("workspace.contacts.upload_contacts_error_duplicate_mappings", {
          attributes: duplicateAttributeKeys.join(", "),
        })
      );
      errorContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setLoading(false);
      return;
    }

    // The import's caps on the map (entries, key lengths), as the route checks them.
    const parsedAttributeMap = ZContactCSVAttributeMap.safeParse(attributeMap);
    if (!parsedAttributeMap.success) {
      setError(parsedAttributeMap.error.issues[0].message);
      setLoading(false);
      return;
    }

    const transformedCsvData = csvResponse.map((record) => {
      const newRecord: Record<string, string> = {};
      for (const [key, value] of Object.entries(record)) {
        // if the key is in the attribute map, we wanna replace it
        if (attributeMap[key]) {
          const attrKeyId = attributeMap[key];
          const attrKey = contactAttributeKeys.find((attributeKey) => attributeKey.id === attrKeyId);

          if (attrKey) {
            newRecord[attrKey.key] = value;
          } else {
            newRecord[attrKeyId] = value;
          }
        } else {
          newRecord[key] = value;
        }
      }

      return newRecord;
    });

    // The directory's matching column (and userId) present, filled in and unique, read through the mapping:
    // the same check the import route runs on these rows.
    const identityCheck = getContactCSVUploadSchema(matchingKey).safeParse(transformedCsvData);
    if (!identityCheck.success) {
      setError(identityCheck.error.issues[0].message);
      errorContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setLoading(false);
      return;
    }

    let result: Awaited<ReturnType<typeof importContacts>>;
    try {
      result = await importContacts(workspaceId, {
        csvData: transformedCsvData,
        duplicateContactsAction,
        attributeMap,
      });
    } catch (importError) {
      // A refused record or cap names itself; anything without a message gets the generic one.
      setError(getV3ApiErrorMessage(importError, t("workspace.contacts.upload_contacts_error_generic")));
      setLoading(false);
      return;
    }

    if ("validationErrors" in result) {
      const { validationErrors } = result;
      const errorMessages = validationErrors.map((err) => {
        const sampleInvalid = err.invalidValues.slice(0, 3).join(", ");
        const additionalCount = err.invalidValues.length - 3;
        const suffix = additionalCount > 0 ? ` (${additionalCount.toString()} more)` : "";
        return t("workspace.contacts.upload_contacts_error_attribute_type_mismatch", {
          key: err.key,
          dataType: err.dataType,
          values: `${sampleInvalid}${suffix}`,
        });
      });
      setError(errorMessages.join("\n"));
      setLoading(false);
      return;
    }

    setError("");
    toast.success(t("workspace.contacts.upload_contacts_success"));
    if (result.multiMatchCount > 0) {
      toast(t("workspace.contacts.upload_contacts_multi_match", { count: result.multiMatchCount }));
    }
    if (result.leftOutCounts.email > 0) {
      toast(t("workspace.contacts.upload_contacts_emails_left_out", { count: result.leftOutCounts.email }));
    }
    if (result.leftOutCounts.userId > 0) {
      toast(
        t("workspace.contacts.upload_contacts_user_ids_left_out", { count: result.leftOutCounts.userId })
      );
    }
    resetState(true);

    router.refresh();
    // The lists read through TanStack Query, which a router refresh does not reach.
    void queryClient.invalidateQueries({ queryKey: contactQueryKeys.all });
  };

  // A new CSV (or a new set of attribute keys) re-runs the column auto-match. Adjusted during render.
  const [matchedInputs, setMatchedInputs] = useState({ csvColumns, contactAttributeKeys });
  if (
    matchedInputs.csvColumns !== csvColumns ||
    matchedInputs.contactAttributeKeys !== contactAttributeKeys
  ) {
    setMatchedInputs({ csvColumns, contactAttributeKeys });
    setAttributeMap(matchCsvColumnsToAttributeKeys(csvColumns, contactAttributeKeys));
  }

  // Every mapping change re-validates the columns and replaces the shown error with the result.
  // Adjusted during render.
  const mappingInputs = { attributeMap, contactAttributeKeys, csvColumns, rowCount: csvResponse.length, t };
  const [validatedInputs, setValidatedInputs] = useState(mappingInputs);
  if (
    (Object.keys(mappingInputs) as (keyof typeof mappingInputs)[]).some(
      (key) => mappingInputs[key] !== validatedInputs[key]
    )
  ) {
    setValidatedInputs(mappingInputs);
    if (csvColumns.length && csvResponse.length) {
      const { invalidColumns, reservedColumns } = findUnmappableCsvColumns(
        csvColumns,
        attributeMap,
        contactAttributeKeys
      );
      const errorMessages: string[] = [];

      if (invalidColumns.length > 0) {
        errorMessages.push(
          t("workspace.contacts.invalid_csv_column_names", {
            columns: invalidColumns.join(", "),
          })
        );
      }

      if (reservedColumns.length > 0) {
        errorMessages.push(
          t("workspace.contacts.invalid_csv_reserved_column_names", {
            columns: reservedColumns.join(", "),
            reservedKeys: RESERVED_FUTURE_DEFAULT_ATTRIBUTE_SAFE_IDENTIFIER_KEYS_TEXT,
          })
        );
      }

      setError(errorMessages.join("\n"));
    }
  }

  useEffect(() => {
    if (error && errorContainerRef.current) {
      // Small delay to ensure DOM has updated and the alert is visible
      const timeoutId = setTimeout(() => {
        errorContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 100);
      return () => clearTimeout(timeoutId);
    }
    return undefined;
  }, [error]);

  // Function to download an example CSV
  const handleDownloadExampleCSV = () => {
    const exampleData: Record<string, string>[] = [
      {
        email: "user1@example.com",
        user_id: "1001",
        first_name: "John",
        last_name: "Doe",
        age: "28",
        plan: "premium",
        signup_date: "2024-01-15",
      },
      {
        email: "user2@example.com",
        user_id: "1002",
        first_name: "Jane",
        last_name: "Smith",
        age: "34",
        plan: "free",
        signup_date: "2024-02-20",
      },
      {
        email: "user3@example.com",
        user_id: "1003",
        first_name: "Mark",
        last_name: "Jones",
        age: "45",
        plan: "enterprise",
        signup_date: "2023-11-08",
      },
      {
        email: "user4@example.com",
        user_id: "1004",
        first_name: "Emily",
        last_name: "Brown",
        age: "22",
        plan: "premium",
        signup_date: "2024-03-01",
      },
      {
        email: "user5@example.com",
        user_id: "1005",
        first_name: "David",
        last_name: "Wilson",
        age: "31",
        plan: "free",
        signup_date: "2024-01-28",
      },
    ];

    const headers = Object.keys(exampleData[0]);
    const csvRows = [headers.join(","), ...exampleData.map((row) => headers.map((h) => row[h]).join(","))];
    const csvString = csvRows.join("\n");
    const csvContent = "data:text/csv;charset=utf-8," + encodeURIComponent(csvString);

    const link = document.createElement("a");
    link.setAttribute("href", csvContent);
    link.setAttribute("download", "example.csv");
    document.body.appendChild(link); // Required for Firefox
    link.click();
    document.body.removeChild(link);
  };

  const handleDragOver = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();

    // Only show copy cursor if file is CSV
    const items = getDraggedItems(e);
    const isCSV = items.some(
      (item) => item.type === "text/csv" || (item.type === "" && item.kind === "file") // For when type isn't available
    );

    setDropEffect(e, isCSV ? "copy" : "none");
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const file = getDroppedFiles(e)[0];
    if (file) {
      processCSVFile(file);
    }
  };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={disabled}>
        {t("common.upload")} CSV
        <PlusIcon />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(newOpen) => {
          setOpen(newOpen);
          if (!newOpen) {
            setError("");
          }
        }}>
        <DialogContent
          disableCloseOnOutsideClick={true}
          unconstrained={true}
          style={{ scrollbarGutter: "stable" }}>
          <DialogHeader>
            <FileUpIcon />
            <DialogTitle>{t("common.upload")} CSV</DialogTitle>
            <DialogDescription>{t("workspace.contacts.upload_contacts_modal_description")}</DialogDescription>
          </DialogHeader>

          <DialogBody unconstrained={false}>
            <div className="flex flex-col gap-4">
              {error ? (
                <div ref={errorContainerRef}>
                  <Alert variant="error" size="small">
                    {error}
                  </Alert>
                </div>
              ) : null}
              <div className="flex flex-col gap-2">
                <div className="no-scrollbar rounded-md border-2 border-dashed border-slate-300 bg-slate-50 p-4">
                  {!csvResponse.length ? (
                    <div>
                      <label
                        htmlFor="file"
                        className={cn(
                          "relative flex cursor-pointer flex-col items-center justify-center rounded-lg hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:hover:border-slate-500 dark:hover:bg-slate-800"
                        )}
                        onDragOver={(e) => handleDragOver(e)}
                        onDrop={(e) => handleDrop(e)}>
                        <div className="flex flex-col items-center justify-center pt-5 pb-6">
                          <ArrowUpFromLineIcon className="h-6 text-slate-500" />
                          <p className={cn("mt-2 text-center text-sm text-slate-500")}>
                            <span className="font-semibold">{t("common.upload_input_description")}</span>
                          </p>
                          <input
                            type="file"
                            id={"file"}
                            name={"file"}
                            accept=".csv"
                            className="hidden"
                            onChange={handleFileUpload}
                          />
                        </div>
                      </label>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-4">
                      <h3 className="font-medium text-slate-500">
                        {t("workspace.contacts.upload_contacts_modal_preview")}
                      </h3>
                      <div className="max-h-[300px] w-full overflow-auto rounded-md border border-slate-300">
                        <CsvTable data={[...csvResponse.slice(0, 11)]} />
                      </div>
                    </div>
                  )}
                </div>
                {!csvResponse.length && (
                  <div className="flex justify-start">
                    <Button onClick={handleDownloadExampleCSV} variant="secondary">
                      {t("workspace.contacts.upload_contacts_modal_download_example_csv")}
                    </Button>
                  </div>
                )}
              </div>

              {csvResponse.length > 0 ? (
                <div className="flex flex-col">
                  <h3 className="font-medium text-slate-900">
                    {t("workspace.contacts.upload_contacts_modal_attributes_title")}
                  </h3>
                  <p className="mb-2 text-slate-500">
                    {t("workspace.contacts.upload_contacts_modal_attributes_description")}
                  </p>

                  <div className="grid grid-cols-[minmax(150px,1fr)_minmax(200px,2fr)] gap-x-4 gap-y-3">
                    <div className="font-medium text-slate-900">
                      {t("workspace.contacts.upload_contacts_modal_csv_column_header")}
                    </div>
                    <div className="font-medium text-slate-900">
                      {t("workspace.contacts.upload_contacts_modal_attribute_header")}
                    </div>

                    {validCsvColumns.map((column, index) => {
                      return (
                        <UploadContactsAttributes
                          key={index}
                          csvColumn={column}
                          attributeMap={attributeMap}
                          setAttributeMap={setAttributeMap}
                          contactAttributeKeys={contactAttributeKeys}
                        />
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="flex flex-col gap-2">
                <h3 className="font-medium text-slate-900">
                  {t("workspace.contacts.upload_contacts_modal_duplicates_title")}
                </h3>
                <p className="text-slate-500">
                  {t("workspace.contacts.upload_contacts_modal_duplicates_description")}
                </p>
                <StylingTabs
                  id="duplicate-contacts"
                  options={[
                    {
                      value: "skip",
                      label: t("workspace.contacts.upload_contacts_modal_duplicates_skip_title"),
                    },
                    {
                      value: "update",
                      label: t("workspace.contacts.upload_contacts_modal_duplicates_update_title"),
                    },
                    {
                      value: "overwrite",
                      label: t("workspace.contacts.upload_contacts_modal_duplicates_overwrite_title"),
                    },
                  ]}
                  defaultSelected={duplicateContactsAction}
                  onChange={(value) => setDuplicateContactsAction(value)}
                  className="max-w-[400px]"
                  tabsContainerClassName="p-1 rounded-lg"
                />

                <div>
                  <p className="text-xs font-medium text-slate-500">
                    {duplicateContactsAction === "skip" &&
                      t("workspace.contacts.upload_contacts_modal_duplicates_skip_description")}
                    {duplicateContactsAction === "update" &&
                      t("workspace.contacts.upload_contacts_modal_duplicates_update_description")}
                    {duplicateContactsAction === "overwrite" &&
                      t("workspace.contacts.upload_contacts_modal_duplicates_overwrite_description")}
                  </p>
                </div>
              </div>

              <UploadDestination destination={destination} matchingKey={matchingKey} />
            </div>
          </DialogBody>

          <DialogFooter>
            {csvResponse.length > 0 ? (
              <Button
                variant="secondary"
                onClick={() => {
                  resetState();
                }}>
                {t("workspace.contacts.upload_contacts_modal_pick_different_file")}
              </Button>
            ) : null}

            <Button
              onClick={handleUpload}
              loading={loading}
              disabled={loading || !csvResponse.length || !!error}>
              {t("workspace.contacts.upload_contacts_modal_upload_btn")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
