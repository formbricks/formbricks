"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { handleFileUpload } from "@/modules/storage/file-upload";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { ContentListSetting } from "@/modules/ui/components/content-list";
import { FileInput } from "@/modules/ui/components/file-input";
import { Label } from "@/modules/ui/components/label";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import type { TPopupSection } from "../../../lib/popup";
import { popupUploads } from "../../../lib/popup-editor";
import { POPUP_IMAGE_EXTENSIONS, POPUP_MAX_IMAGE_SIZE_MB } from "../../../lib/popup-limits";
import { PopupColorField } from "./popup-color-field";

const PHOTO_EXTENSIONS = [...POPUP_IMAGE_EXTENSIONS];

/** A colour a new background starts with: white, the same in dark until the author sets one. */
const NEW_COLOR = { light: "#ffffff", dark: null };

type TBackgroundChoice = TPopupSection["background"]["type"];

/** An open Section row: its background, where its content sits, and a background behind the items. */
export const PopupSectionSettings = ({
  section,
  onChange,
  onPatch,
  workspaceId,
  isStorageConfigured,
}: Readonly<{
  section: TPopupSection;
  onChange: (section: TPopupSection) => void;
  /** Merges fields into the Section as it is when it runs: for an upload, which finishes after other edits. */
  onPatch: (patch: Partial<Omit<TPopupSection, "id" | "items">>) => void;
  workspaceId: string;
  isStorageConfigured: boolean;
}>) => {
  const { t } = useTranslation();
  const id = `popup-section-${section.id}`;
  // Photo is picked before its file exists, and a Section holds a photo only with its file: until the
  // upload is done the tab shows Photo over a Section with no background.
  const [isPickingPhoto, setIsPickingPhoto] = useState(false);
  const { background } = section;
  const backgroundChoice: TBackgroundChoice = isPickingPhoto ? "photo" : background.type;
  // The choice as it is now, for an upload that finishes after the author picked another background.
  const choiceRef = useRef(backgroundChoice);
  useEffect(() => {
    choiceRef.current = backgroundChoice;
  }, [backgroundChoice]);

  const setBackground = (choice: TBackgroundChoice) => {
    // A photo still uploading no longer lands, even from a settings row closed since.
    if (choice !== backgroundChoice) popupUploads.invalidate(section.id);
    setIsPickingPhoto(choice === "photo" && background.type !== "photo");
    if (choice === background.type) return;
    if (choice === "color") onChange({ ...section, background: { type: "color", color: NEW_COLOR } });
    else onChange({ ...section, background: { type: "none" } });
  };

  return (
    <>
      <ContentListSetting
        label={t("workspace.creatives.popup.background")}
        labelId={`${id}-background-toggle-label`}
        help={t("workspace.creatives.popup.background_help")}>
        <div className="w-64">
          <TabToggle
            id={`${id}-background`}
            value={backgroundChoice}
            onChange={setBackground}
            options={[
              { value: "none", label: t("workspace.creatives.popup.none") },
              { value: "color", label: t("workspace.creatives.popup.color") },
              { value: "photo", label: t("workspace.creatives.popup.photo") },
            ]}
          />
        </div>
      </ContentListSetting>
      {background.type === "color" && (
        <ContentListSetting>
          <PopupColorField
            color={background.color}
            onChange={(color) => onChange({ ...section, background: { type: "color", color } })}
          />
        </ContentListSetting>
      )}
      {backgroundChoice === "photo" && (
        <ContentListSetting>
          {/* `FileInput` suffixes its uploader's name to the id it is given: this names the file input. */}
          <Label htmlFor={`${id}-photo-selected-file`} className="sr-only">
            {t("workspace.creatives.popup.photo_file")}
          </Label>
          <FileInput
            id={`${id}-photo`}
            allowedFileExtensions={PHOTO_EXTENSIONS}
            maxSizeInMB={POPUP_MAX_IMAGE_SIZE_MB}
            workspaceId={workspaceId}
            isStorageConfigured={isStorageConfigured}
            fileUrl={background.type === "photo" ? background.url : undefined}
            uploadFile={(file) =>
              popupUploads.track(section.id, () => handleFileUpload(file, workspaceId, PHOTO_EXTENSIONS))
            }
            onFileUpload={(urls) => {
              if (choiceRef.current !== "photo") return;
              const url = urls?.[0];
              // An earlier upload finishing after a newer one leaves the newer photo in place.
              if (url && !popupUploads.accepts(section.id, url)) return;
              setIsPickingPhoto(!url);
              onPatch({ background: url ? { type: "photo", url } : { type: "none" } });
            }}
          />
          <p className="mt-2 text-xs text-slate-500">
            {t("workspace.creatives.popup.image_file_hint", { size: POPUP_MAX_IMAGE_SIZE_MB })}
          </p>
        </ContentListSetting>
      )}
      <ContentListSetting
        label={t("workspace.creatives.popup.content_position")}
        labelId={`${id}-position-toggle-label`}
        help={t("workspace.creatives.popup.content_position_help")}>
        <div className="w-64">
          <TabToggle
            id={`${id}-position`}
            value={section.contentPosition}
            onChange={(contentPosition) => onChange({ ...section, contentPosition })}
            options={[
              { value: "left", label: t("workspace.creatives.popup.position_left") },
              { value: "middle", label: t("workspace.creatives.popup.position_middle") },
              { value: "right", label: t("workspace.creatives.popup.position_right") },
            ]}
          />
        </div>
      </ContentListSetting>
      {/* A card behind the content only matters on a photo; one set before stays here, so it can be removed. */}
      {(background.type === "photo" || section.contentBackground) && (
        <>
          <ContentListSetting
            label={t("workspace.creatives.popup.content_background")}
            labelId={`${id}-content-background-toggle-label`}
            help={t("workspace.creatives.popup.content_background_help")}>
            <div className="w-64">
              <TabToggle
                id={`${id}-content-background`}
                value={section.contentBackground ? "color" : "none"}
                onChange={(choice) =>
                  onChange({ ...section, contentBackground: choice === "color" ? NEW_COLOR : null })
                }
                options={[
                  { value: "none", label: t("workspace.creatives.popup.none") },
                  { value: "color", label: t("workspace.creatives.popup.color") },
                ]}
              />
            </div>
          </ContentListSetting>
          {section.contentBackground && (
            <ContentListSetting>
              <PopupColorField
                color={section.contentBackground}
                onChange={(contentBackground) => onChange({ ...section, contentBackground })}
              />
            </ContentListSetting>
          )}
        </>
      )}
      {background.type === "photo" && !section.contentBackground && (
        <ContentListSetting>
          <Alert variant="warning" alertRole="status">
            <AlertDescription>{t("workspace.creatives.popup.photo_text_hint")}</AlertDescription>
          </Alert>
        </ContentListSetting>
      )}
    </>
  );
};
