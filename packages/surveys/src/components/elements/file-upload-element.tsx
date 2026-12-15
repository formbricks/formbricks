import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { Button, FileUpload, type UploadedFile } from "@formbricks/survey-ui";
import { FILE_UPLOAD_ERROR_NAMES } from "@formbricks/types/errors";
import type { TFileUploadHandler } from "@formbricks/types/formbricks-surveys";
import { type TResponseData, type TResponseTtc } from "@formbricks/types/responses";
import type { TSurveyFileUploadElement } from "@formbricks/types/surveys/elements";
import { type SubmitContributor } from "@/lib/block-submit";
import { getLocalizedValue } from "@/lib/i18n";
import { preparePhoto } from "@/lib/photo-optimization/client";
import { PhotoOptimizationError } from "@/lib/photo-optimization/limits";
import {
  isOverQuestionSize,
  shouldOptimizePhoto,
  validateSourceSelection,
} from "@/lib/photo-optimization/selection";
import { FileUploadQueue, type UploadJob } from "@/lib/photo-optimization/upload-queue";
import { getUpdatedTtc, useTtc } from "@/lib/ttc";

interface FileUploadElementProps {
  element: TSurveyFileUploadElement;
  value: string[];
  onChange: (responseData: TResponseData) => void;
  onFileUpload: TFileUploadHandler;
  surveyId: string;
  languageCode: string;
  ttc: TResponseTtc;
  setTtc: (ttc: TResponseTtc) => void;
  autoFocusEnabled: boolean;
  currentElementId: string;
  errorMessage?: string;
  registerSubmitContributor: (elementId: string, contributor: SubmitContributor | null) => void;
  disabled?: boolean;
}

const FILE_LIMIT = 25;
const toBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("Unable to read file"));
    reader.readAsDataURL(file);
  });
const displayFileName = (url: string): string => {
  let name = url.split("?")[0].split("/").pop() ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    /* Keep a malformed legacy name visible. */
  }
  const marker = name.indexOf("--fid--");
  return marker < 0 ? name : `${name.slice(0, marker)}.${name.split(".").pop() ?? ""}`;
};

export function FileUploadElement({
  element,
  value,
  onChange,
  onFileUpload,
  surveyId,
  languageCode,
  ttc,
  setTtc,
  currentElementId,
  errorMessage: centralizedErrorMessage,
  registerSubmitContributor,
  disabled = false,
}: Readonly<FileUploadElementProps>) {
  const { t } = useTranslation();
  const [startTime, setStartTime] = useState(() => performance.now());
  const [fileErrorMessage, setFileErrorMessage] = useState<string>();
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const latestValueRef = useRef(value ?? []);
  const callbacksRef = useRef({ element, surveyId, onChange, onFileUpload });
  useLayoutEffect(() => {
    callbacksRef.current = { element, surveyId, onChange, onFileUpload };
  });
  useLayoutEffect(() => {
    latestValueRef.current = value ?? [];
  }, [value]);
  useTtc(element.id, ttc, setTtc, startTime, setStartTime, element.id === currentElementId);

  const [queue] = useState(
    () =>
      new FileUploadQueue({
        prepare: async (file, signal) => {
          const question = callbacksRef.current.element;
          const output = shouldOptimizePhoto(question, file.name)
            ? await preparePhoto(file, question.maxSizeInMB, signal)
            : file;
          if (isOverQuestionSize(output, question.maxSizeInMB)) {
            throw new PhotoOptimizationError("output_limit");
          }
          return output;
        },
        upload: async (file, originalName, signal, retry) => {
          const callbacks = callbacksRef.current;
          return callbacks.onFileUpload(
            { name: file.name, type: file.type, base64: await toBase64(file) },
            {
              allowedFileExtensions: callbacks.element.allowedFileExtensions,
              surveyId: callbacks.surveyId,
              elementId: callbacks.element.id,
              optimizedPhoto: shouldOptimizePhoto(callbacks.element, originalName),
            },
            signal,
            retry
          );
        },
        success: (url, name) => {
          const callbacks = callbacksRef.current;
          setFileNames((previous) => ({ ...previous, [url]: name }));
          const urls = callbacks.element.allowMultipleFiles ? [...latestValueRef.current, url] : [url];
          latestValueRef.current = urls;
          callbacks.onChange({ [callbacks.element.id]: urls });
        },
        change: setJobs,
      })
  );
  useEffect(() => () => queue.dispose(), [queue]);
  useEffect(() => {
    registerSubmitContributor(element.id, {
      hasAnswer: () => latestValueRef.current.length > 0,
      capture: () => async () => {
        if (!(await queue.settle())) return { ok: false };
        return { ok: true, data: { [element.id]: [...latestValueRef.current] } };
      },
    });
    return () => registerSubmitContributor(element.id, null);
  }, [element.id, queue, registerSubmitContributor]);

  const handleFileSelect = (files: FileList): void => {
    if (disabled) return;
    setFileErrorMessage(undefined);
    const selected = Array.from(files);
    const max = element.allowMultipleFiles ? FILE_LIMIT : 1;
    if (selected.length + latestValueRef.current.length + queue.size > max) {
      setFileErrorMessage(
        element.allowMultipleFiles
          ? t("errors.file_input.you_can_only_upload_a_maximum_of_files", { FILE_LIMIT: max })
          : t("errors.file_input.only_one_file_can_be_uploaded_at_a_time")
      );
      return;
    }
    const names = new Set(
      [...latestValueRef.current.map((url) => fileNames[url] ?? displayFileName(url)), ...queue.names].map(
        (name) => name.toLowerCase()
      )
    );
    for (const file of selected) {
      if (names.has(file.name.toLowerCase())) {
        setFileErrorMessage(t("errors.file_input.duplicate_files", { duplicateNames: file.name }));
        continue;
      }
      const sourceError = validateSourceSelection(file, element);
      if (sourceError) {
        const messages = {
          extension: t("errors.file_input.no_valid_file_types_selected"),
          size: t("errors.file_input.file_size_exceeded", {
            fileNames: file.name,
            maxSizeInMB: element.maxSizeInMB,
          }),
          photo: t("errors.file_input.photo_optimization_failed"),
        };
        setFileErrorMessage(messages[sourceError]);
        continue;
      }
      if (queue.add(file, shouldOptimizePhoto(element, file.name))) names.add(file.name.toLowerCase());
      else setFileErrorMessage(t("errors.file_input.upload_queue_full"));
    }
  };
  const errorFor = (error: unknown): string => {
    if (error instanceof PhotoOptimizationError) {
      return error.code === "output_limit" && element.maxSizeInMB
        ? t("errors.file_input.file_size_exceeded_alert", { maxSizeInMB: element.maxSizeInMB })
        : t("errors.file_input.photo_optimization_failed");
    }
    if (error instanceof Error && error.name === FILE_UPLOAD_ERROR_NAMES.FILE_TOO_LARGE) return error.message;
    if (error instanceof Error && error.name === FILE_UPLOAD_ERROR_NAMES.INVALID_FILE_NAME)
      return t("errors.file_input.invalid_file_name");
    if (
      error instanceof Error &&
      (error.name === FILE_UPLOAD_ERROR_NAMES.STORAGE_NOT_CONFIGURED ||
        error.name === FILE_UPLOAD_ERROR_NAMES.STORAGE_UPLOAD_FAILED)
    )
      return t("errors.file_input.upload_service_unavailable");
    return t("errors.file_input.upload_failed");
  };
  const handleChange = (files: UploadedFile[]) => {
    setFileNames(Object.fromEntries(files.map((file) => [file.url, file.name])));
    latestValueRef.current = files.map((file) => file.url);
    onChange({ [element.id]: latestValueRef.current });
  };
  const handleSubmit = (event: Event) => {
    event.preventDefault();
    setTtc(getUpdatedTtc(ttc, element.id, performance.now() - startTime));
  };
  return (
    <form key={element.id} onSubmit={handleSubmit} className="w-full">
      <FileUpload
        elementId={element.id}
        inputId={element.id}
        headline={getLocalizedValue(element.headline, languageCode)}
        description={element.subheader ? getLocalizedValue(element.subheader, languageCode) : undefined}
        value={(value ?? []).map((url) => ({ url, name: fileNames[url] ?? displayFileName(url) }))}
        onChange={handleChange}
        onFileSelect={handleFileSelect}
        allowMultiple={element.allowMultipleFiles}
        allowedFileExtensions={element.allowedFileExtensions}
        required={element.required}
        requiredLabel={t("common.required")}
        errorMessage={centralizedErrorMessage ?? fileErrorMessage}
        isUploading={jobs.some((job) => job.state === "pending")}
        disabled={disabled}
        imageUrl={element.imageUrl}
        imageAltText={getLocalizedValue(element.imageAltText, languageCode)}
        videoUrl={element.videoUrl}
        placeholderText={t("errors.file_input.placeholder_text")}
        uploadingText={t("errors.file_input.uploading")}
      />
      {jobs
        .filter((job) => job.state === "failed")
        .map((job) => (
          <div key={job.id} className="text-input-text mt-2 space-y-2 text-sm" role="alert">
            <p>
              {job.name}: {errorFor(job.error)}
            </p>
            <div className="flex gap-4">
              <Button
                type="button"
                variant="link"
                size="custom"
                className="text-input-text p-0 underline"
                disabled={disabled}
                aria-label={t("errors.file_input.retry_named_upload", { fileName: job.name })}
                onClick={() => queue.retry(job.id)}>
                {t("errors.file_input.retry_upload")}
              </Button>
              <Button
                type="button"
                variant="link"
                size="custom"
                className="text-input-text p-0 underline"
                disabled={disabled}
                aria-label={t("errors.file_input.remove_named_upload", { fileName: job.name })}
                onClick={() => queue.remove(job.id)}>
                {t("errors.file_input.remove_failed_upload")}
              </Button>
            </div>
          </div>
        ))}
    </form>
  );
}
