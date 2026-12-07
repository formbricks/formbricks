import type { TAllowedFileExtension } from "@formbricks/types/storage";
import { FileInput, type TFileInputUpload } from "@/modules/ui/components/file-input";

interface UploadImageSurveyBgProps {
  readonly workspaceId: string;
  readonly handleBgChange: (url: string, bgType: string) => void;
  readonly background: string;
  readonly isStorageConfigured: boolean;
  /** Where the image goes instead of the workspace's storage, and the types that upload accepts. */
  readonly imageUpload?: TBackgroundImageUpload;
}

export type TBackgroundImageUpload = Readonly<{
  uploadFile: TFileInputUpload;
  allowedFileExtensions: TAllowedFileExtension[];
}>;

const SURVEY_BACKGROUND_EXTENSIONS: TAllowedFileExtension[] = ["png", "jpeg", "jpg", "webp", "heic"];

export const UploadImageSurveyBg = ({
  workspaceId,
  handleBgChange,
  background,
  isStorageConfigured = true,
  imageUpload,
}: UploadImageSurveyBgProps) => {
  return (
    <div className="mt-2 w-full">
      <div className="flex w-full items-center justify-center">
        <FileInput
          id="survey-bg-file-input"
          allowedFileExtensions={imageUpload?.allowedFileExtensions ?? SURVEY_BACKGROUND_EXTENSIONS}
          uploadFile={imageUpload?.uploadFile}
          workspaceId={workspaceId}
          onFileUpload={(url: string[] | undefined, _fileType: "image" | "video") => {
            if (url && url.length > 0) {
              handleBgChange(url[0], "upload");
            } else {
              handleBgChange("", "upload");
            }
          }}
          fileUrl={background}
          maxSizeInMB={5}
          isStorageConfigured={isStorageConfigured}
        />
      </div>
    </div>
  );
};
