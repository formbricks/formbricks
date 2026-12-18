import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { FileUpload, type UploadedFile } from "@formbricks/survey-ui";
import { FILE_UPLOAD_ERROR_NAMES } from "@formbricks/types/errors";
import { type TResponseData, type TResponseTtc } from "@formbricks/types/responses";
import type { TSurveyFileUploadElement } from "@formbricks/types/surveys/elements";
import { FILE_LIMIT } from "@/lib/constants";
import { prepareFilesForUpload } from "@/lib/file-upload-selection";
import { getLocalizedValue } from "@/lib/i18n";
import {
  type TNativeFilePickSubscription,
  nativePickerMimeTypes,
  subscribeToNativeFilePick,
} from "@/lib/native-file-pick";
import { createBlobPhotoWorker } from "@/lib/photo-optimization/blob-worker";
import { optimizePhotos } from "@/lib/photo-optimization/optimize-photos";
import { getUpdatedTtc, useTtc } from "@/lib/ttc";

interface FileUploadElementProps {
  element: TSurveyFileUploadElement;
  value: string[];
  onChange: (responseData: TResponseData) => void;
  onFileUpload: (file: any, config?: any) => Promise<string>;
  surveyId: string;
  languageCode: string;
  ttc: TResponseTtc;
  setTtc: (ttc: TResponseTtc) => void;
  autoFocusEnabled: boolean;
  currentElementId: string;
  errorMessage?: string;
}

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
}: Readonly<FileUploadElementProps>) {
  const [startTime, setStartTime] = useState(() => performance.now());
  const [fileErrorMessage, setFileErrorMessage] = useState<string | undefined>(undefined);
  const [isUploading, setIsUploading] = useState(false);
  const isCurrent = element.id === currentElementId;
  const isRequired = element.required;

  useTtc(element.id, ttc, setTtc, startTime, setStartTime, isCurrent);
  const { t } = useTranslation();
  const [fileNames, setFileNames] = useState<Record<string, string>>({});

  // An upload calls `onChange` when it finishes, seconds after the render it started in. Reading
  // the file list from here instead of that render's `value` keeps files added or removed since.
  const latestValueRef = useRef(value);
  useEffect(() => {
    latestValueRef.current = value;
  }, [value]);
  // Files picked but still uploading. Overlapping uploads all land in the answer, so the file
  // limit has to count these too, or two picks at 24 files would end at 26.
  const uploadingFileCountRef = useRef(0);

  // Use centralized error message for required validation, file-specific errors for upload issues
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty message falls back too
  const errorMessage = centralizedErrorMessage || fileErrorMessage;

  // Convert string[] to UploadedFile[] for survey-ui component
  const convertToUploadedFiles = (urls: string[]): UploadedFile[] => {
    return urls.map((url) => {
      // Check if we have the name stored locally
      if (fileNames[url]) {
        return {
          name: fileNames[url],
          url,
        };
      }

      // Extract filename from URL path
      const urlPath = url.split("?")[0]; // Remove query params
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty last path segment falls back too
      let fileName = urlPath.split("/").pop() || "Unknown file";

      try {
        fileName = decodeURIComponent(fileName);
      } catch (e) {
        console.error(`Error decoding file name: ${String(e)}`);
      }

      // Clean up Formbricks storage pattern: name--fid--uuid.ext
      if (fileName.includes("--fid--")) {
        const parts = fileName.split("--fid--");
        const extension = fileName.split(".").pop();
        if (parts[0] && extension) {
          fileName = `${parts[0]}.${extension}`;
        }
      }

      return {
        name: fileName,
        url,
      };
    });
  };

  // Convert UploadedFile[] to string[] for the onChange callback
  const convertToStringArray = (files: UploadedFile[]): string[] => {
    return files.map((file) => file.url);
  };

  const handleChange = (files: UploadedFile[]) => {
    // Clear file-specific errors when user uploads files (centralized errors are cleared by block-conditional)
    setFileErrorMessage(undefined);

    // Store names locally
    const newFileNames: Record<string, string> = {};
    files.forEach((f) => {
      newFileNames[f.url] = f.name;
    });
    setFileNames((prev) => ({ ...prev, ...newFileNames }));

    const urls = convertToStringArray(files);
    latestValueRef.current = urls;
    onChange({ [element.id]: urls });
  };

  /**
   * Convert File to base64
   */
  const toBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
    });

  /** Names of the files already in the answer. */
  const getExistingFileNames = useCallback(
    (): string[] => (value || []).map((url) => fileNames[url] || (url.split("/").pop() ?? "")),
    [value, fileNames]
  );

  /**
   * Filter duplicate files by the names picked. `prepareFilesForUpload` checks again on the names
   * they upload under, after optimizing renames a photo to `.jpg`.
   */
  const filterDuplicateFiles = useCallback(
    (files: File[]): { filteredFiles: File[]; duplicateFiles: File[] } => {
      const existingFileNames = new Set(getExistingFileNames().map((name) => name.toLowerCase()));

      const duplicateFiles = files.filter((file) => existingFileNames.has(file.name.toLowerCase()));

      const filteredFiles = files.filter((file) => !existingFileNames.has(file.name.toLowerCase()));

      if (duplicateFiles.length > 0) {
        const duplicateNames = duplicateFiles.map((file) => file.name).join(", ");
        setFileErrorMessage(t("errors.file_input.duplicate_files", { duplicateNames }));
      }

      return { filteredFiles, duplicateFiles };
    },
    [getExistingFileNames, t]
  );

  /**
   * Validate file limits
   */
  const validateFileLimits = useCallback(
    (fileArray: File[]): boolean => {
      if (!element.allowMultipleFiles && fileArray.length > 1) {
        setFileErrorMessage(t("errors.file_input.only_one_file_can_be_uploaded_at_a_time"));
        return false;
      }

      const fileCount = (latestValueRef.current?.length || 0) + uploadingFileCountRef.current;
      if (element.allowMultipleFiles && fileCount + fileArray.length > FILE_LIMIT) {
        setFileErrorMessage(t("errors.file_input.you_can_only_upload_a_maximum_of_files", { FILE_LIMIT }));
        return false;
      }

      return true;
    },
    [element.allowMultipleFiles, t]
  );

  /**
   * With "Optimize photos" on, shrinks the photos under the "Uploading…" state. The files count as
   * uploading for the file limit meanwhile, so an overlapping pick can't pass it.
   */
  const optimizeWhileUploading = useCallback(
    async (files: File[]): Promise<File[]> => {
      setIsUploading(true);
      uploadingFileCountRef.current += files.length;
      try {
        return await optimizePhotos(files, element.allowedFileExtensions, createBlobPhotoWorker);
      } finally {
        uploadingFileCountRef.current -= files.length;
        setIsUploading(uploadingFileCountRef.current > 0);
      }
    },
    [element.allowedFileExtensions]
  );

  /**
   * Validates and filters files by extension and size, optimizing photos in between
   */
  const validateAndFilterFiles = useCallback(
    async (files: File[]): Promise<{ filesToUpload: File[]; sizeRejectedFiles: string[] }> => {
      const { filesToUpload, noValidType, sizeRejectedFiles, duplicateFiles } = await prepareFilesForUpload(
        files,
        element,
        optimizeWhileUploading,
        getExistingFileNames()
      );
      if (noValidType) {
        setFileErrorMessage(t("errors.file_input.no_valid_file_types_selected"));
      }

      if (duplicateFiles.length > 0) {
        setFileErrorMessage(
          t("errors.file_input.duplicate_files", { duplicateNames: duplicateFiles.join(", ") })
        );
      }

      if (sizeRejectedFiles.length > 0 && element.maxSizeInMB) {
        const rejectedFileNames = sizeRejectedFiles.join(", ");
        setFileErrorMessage(
          t("errors.file_input.file_size_exceeded", {
            fileNames: rejectedFileNames,
            maxSizeInMB: element.maxSizeInMB,
          })
        );
      }

      return { filesToUpload, sizeRejectedFiles };
    },
    [element, optimizeWhileUploading, getExistingFileNames, t]
  );

  /**
   * Uploads files and updates state
   */
  const uploadFiles = useCallback(
    async (filesToUpload: File[]): Promise<void> => {
      setIsUploading(true);
      uploadingFileCountRef.current += filesToUpload.length;

      try {
        // Convert files to base64 and upload
        const uploadPromises = filesToUpload.map(async (file) => {
          const base64 = await toBase64(file);
          const uploadedUrl = await onFileUpload(
            {
              name: file.name,
              type: file.type,
              base64,
            },
            {
              allowedFileExtensions: element.allowedFileExtensions,
              surveyId,
              elementId: element.id,
            }
          );
          return { name: file.name, url: uploadedUrl };
        });

        const uploadedFiles = await Promise.all(uploadPromises);

        // Store file names
        const newFileNames: Record<string, string> = {};
        uploadedFiles.forEach((f) => {
          newFileNames[f.url] = f.name;
        });
        setFileNames((prev) => ({ ...prev, ...newFileNames }));

        // Update value
        const newUrls = uploadedFiles.map((f) => f.url);
        const nextValue = element.allowMultipleFiles
          ? [...(latestValueRef.current || []), ...newUrls]
          : newUrls.slice(0, 1);
        // Set before the parent re-renders, so an upload finishing right after this one sees it.
        latestValueRef.current = nextValue;
        onChange({ [element.id]: nextValue });

        // Clear error on success
        setFileErrorMessage(undefined);
      } catch (err: any) {
        // Handle upload errors
        if (err?.name === FILE_UPLOAD_ERROR_NAMES.FILE_TOO_LARGE) {
          setFileErrorMessage(err.message);
        } else if (err?.name === FILE_UPLOAD_ERROR_NAMES.INVALID_FILE_NAME) {
          setFileErrorMessage(t("errors.file_input.invalid_file_name"));
        } else if (
          err?.name === FILE_UPLOAD_ERROR_NAMES.STORAGE_NOT_CONFIGURED ||
          err?.name === FILE_UPLOAD_ERROR_NAMES.STORAGE_UPLOAD_FAILED
        ) {
          setFileErrorMessage(t("errors.file_input.upload_service_unavailable"));
        } else {
          setFileErrorMessage(t("errors.file_input.upload_failed"));
        }
      } finally {
        // On success the files are already in `latestValueRef`; on failure their slots free up.
        // The indicator stays on while another overlapping upload is still running.
        uploadingFileCountRef.current -= filesToUpload.length;
        setIsUploading(uploadingFileCountRef.current > 0);
      }
    },
    [element, surveyId, onChange, onFileUpload, t]
  );

  /**
   * Handle file selection and validation
   */
  const handleFileSelect = useCallback(
    async (files: FileList | File[]): Promise<void> => {
      // Clear previous errors
      setFileErrorMessage(undefined);

      const fileArray = Array.from(files);

      // Validate file limits first
      if (!validateFileLimits(fileArray)) {
        return;
      }

      // Filter duplicate files
      const { filteredFiles } = filterDuplicateFiles(fileArray);
      if (filteredFiles.length === 0) {
        return; // All files were duplicates
      }

      // Validate and filter files by extension and size
      const { filesToUpload } = await validateAndFilterFiles(filteredFiles);
      if (filesToUpload.length === 0) {
        return; // No valid files to upload
      }

      // Upload files
      await uploadFiles(filesToUpload);
    },
    [validateFileLimits, filterDuplicateFiles, validateAndFilterFiles, uploadFiles]
  );

  // Files picked in the Android SDK's native chooser arrive as a window event and take the same path.
  // A tap anywhere in this form (the SDK opens its chooser from the file input's click) marks this
  // element as the one that takes them; see `subscribeToNativeFilePick`.
  const handleFileSelectRef = useRef(handleFileSelect);
  useEffect(() => {
    handleFileSelectRef.current = handleFileSelect;
  }, [handleFileSelect]);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const subscription: TNativeFilePickSubscription = subscribeToNativeFilePick((files) => {
      void handleFileSelectRef.current(files);
    });
    const form = formRef.current;
    form?.addEventListener("click", subscription.claim);
    return () => {
      form?.removeEventListener("click", subscription.claim);
      subscription.unsubscribe();
    };
  }, []);

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    // Validation is handled by centralized system, just update TTC

    const updatedTtcObj = getUpdatedTtc(ttc, element.id, performance.now() - startTime);
    setTtc(updatedTtcObj);
  };

  return (
    <form key={element.id} ref={formRef} onSubmit={handleSubmit} className="w-full">
      <FileUpload
        elementId={element.id}
        inputId={element.id}
        headline={getLocalizedValue(element.headline, languageCode)}
        description={element.subheader ? getLocalizedValue(element.subheader, languageCode) : undefined}
        value={value ? convertToUploadedFiles(value) : undefined}
        onChange={handleChange}
        onFileSelect={handleFileSelect}
        allowMultiple={element.allowMultipleFiles}
        allowedFileExtensions={element.allowedFileExtensions}
        nativePickerMimeTypes={nativePickerMimeTypes(element.allowedFileExtensions)}
        required={isRequired}
        requiredLabel={t("common.required")}
        errorMessage={errorMessage}
        isUploading={isUploading}
        imageUrl={element.imageUrl}
        imageAltText={getLocalizedValue(element.imageAltText, languageCode)}
        videoUrl={element.videoUrl}
        placeholderText={t("errors.file_input.placeholder_text")}
        uploadingText={t("errors.file_input.uploading")}
      />
    </form>
  );
}
