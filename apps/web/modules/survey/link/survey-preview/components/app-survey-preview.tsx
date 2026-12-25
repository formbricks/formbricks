"use client";

import { MotionConfig } from "framer-motion";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import { getIngestedStorageKeys } from "@formbricks/types/embedded-data-fields";
import type { TSurvey, TSurveyStyling } from "@formbricks/types/surveys/types";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import { useAppLocale } from "@/modules/survey/link/hooks/use-app-locale";
import { getHiddenFieldsFromSearchParams } from "@/modules/survey/link/lib/hidden-fields";
import { getWebAppLocale } from "@/modules/survey/link/lib/utils";
import { getWidgetCloseDelay } from "@/modules/survey/link/survey-preview/lib/widget-close-delay";
import type { TWorkspaceWidgetSettings } from "@/modules/survey/link/survey-preview/lib/widget-settings";
import { MediaBackground } from "@/modules/ui/components/media-background";
import { AppSurveyModal } from "@/modules/ui/components/preview-survey/components/app-survey-modal";
import {
  PreviewModeSwitches,
  PreviewWindowBar,
  type TPreviewMode,
} from "@/modules/ui/components/preview-survey/components/preview-frame";
import {
  PREVIEW_BOUNDARY_CLASS_NAME,
  previewBoundaryProps,
} from "@/modules/ui/components/preview-survey/lib/containment";
import { PreviewAppearanceSwitch } from "@/modules/ui/components/styling-appearance/preview-appearance-switch";
import { useIsMobile } from "@/modules/ui/hooks/use-mobile";
import { SurveyPreviewBar } from "./survey-preview-bar";

interface AppSurveyPreviewProps {
  readonly survey: TSurvey;
  readonly workspace: TWorkspaceWidgetSettings & { styling: TWorkspaceStyling };
  readonly styling: TSurveyStyling | TWorkspaceStyling;
  readonly publicDomain: string;
  readonly languageCode: string;
  readonly customCss?: TRendererCustomCss;
  readonly rendererVersion?: string;
}

/**
 * A web/app survey's preview (ENG-8498): the widget on a mock site, in the frame the survey editor's preview
 * uses. On a small screen the page itself is the site. Closing or finishing the widget leaves it closed, as
 * on a real site, until Restart.
 */
export const AppSurveyPreview = ({
  survey,
  workspace,
  styling,
  publicDomain,
  languageCode,
  customCss,
  rendererVersion,
}: AppSurveyPreviewProps) => {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const isSmallScreen = useIsMobile();
  const [mode, setMode] = useState<TPreviewMode>("desktop");
  const [appearance, setAppearance] = useState<TStylingAppearance>("light");
  const [currentLanguageCode, setCurrentLanguageCode] = useState(languageCode);
  const [run, setRun] = useState(0);
  // Which run was closed, not whether one is: the renderer reports a close a second late, which must not
  // close the run a quick Restart has begun since.
  const [closedRun, setClosedRun] = useState<number | null>(null);
  /** Set once the survey is finished: the widget closes itself after this many milliseconds. */
  const [closeDelay, setCloseDelay] = useState<number | null>(null);

  useAppLocale(getWebAppLocale(currentLanguageCode, survey));

  const jsSurvey = useMemo(() => toJsWorkspaceStateSurvey(survey), [survey]);
  const hiddenFieldsRecord = useMemo(
    () => getHiddenFieldsFromSearchParams(getIngestedStorageKeys(survey), searchParams),
    [survey, searchParams]
  );

  useEffect(() => {
    if (closeDelay === null) return undefined;
    const timer = setTimeout(() => setClosedRun(run), closeDelay);
    return () => clearTimeout(timer);
  }, [closeDelay, run]);

  const restart = () => {
    setCloseDelay(null);
    setRun((count) => count + 1);
  };
  const close = () => setClosedRun(run);

  const changeMode = (nextMode: TPreviewMode) => {
    // The survey starts over in the other frame.
    restart();
    setMode(nextMode);
  };

  const renderWidget = (widgetMode: TPreviewMode) => (
    <AppSurveyModal
      mode={widgetMode}
      isOpen={closedRun !== run}
      surveyKey={run}
      isScaledDown={false}
      survey={jsSurvey}
      workspace={workspace}
      styling={styling}
      appearance={appearance}
      customCss={customCss}
      languageCode={currentLanguageCode}
      onLanguageChange={setCurrentLanguageCode}
      hiddenFieldsRecord={hiddenFieldsRecord}
      appUrl={publicDomain}
      rendererVersion={rendererVersion}
      onClose={close}
      onClickOutside={close}
      onFinished={() => setCloseDelay(getWidgetCloseDelay(survey))}
    />
  );

  const renderFrame = () =>
    mode === "mobile" ? (
      <div className="flex min-h-0 w-full max-w-md flex-1 items-center justify-center">
        <MediaBackground surveyType={survey.type} styling={styling} isMobilePreview>
          {renderWidget("mobile")}
        </MediaBackground>
      </div>
    ) : (
      <div className="flex min-h-0 w-full max-w-6xl flex-1 flex-col overflow-hidden rounded-lg border border-slate-300 bg-white">
        <PreviewWindowBar title={t("workspace.surveys.edit.your_web_app")} />
        <div
          {...previewBoundaryProps}
          className={`flex min-h-0 w-full flex-1 flex-col ${PREVIEW_BOUNDARY_CLASS_NAME}`}>
          {renderWidget("desktop")}
        </div>
      </div>
    );

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-full flex-col bg-slate-50">
        <SurveyPreviewBar onRestart={restart}>
          {isSmallScreen && (
            <div className="rounded-full bg-white">
              <PreviewAppearanceSwitch appearance={appearance} onChange={setAppearance} />
            </div>
          )}
        </SurveyPreviewBar>
        {isSmallScreen ? (
          <main className="min-h-0 w-full flex-1">{renderWidget("mobile")}</main>
        ) : (
          <main className="flex min-h-0 w-full flex-1 flex-col items-center p-6">
            {renderFrame()}
            <PreviewModeSwitches
              previewMode={mode}
              onPreviewModeChange={changeMode}
              appearance={appearance}
              onAppearanceChange={setAppearance}
            />
          </main>
        )}
      </div>
    </MotionConfig>
  );
};
