"use client";

import { MotionConfig, Variants, motion } from "framer-motion";
import { Fragment, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import { resolveDarkColors } from "@formbricks/types/dark-palette";
import { resolveOverlayAppearance } from "@formbricks/types/overlay";
import { getLinkSurveyCardMaxWidth } from "@formbricks/types/styling";
import { TSurvey, TSurveyType } from "@formbricks/types/surveys/types";
import { TWorkspace } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import { type TStylingAppearance } from "@/lib/styling/dark-mode";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import {
  getLinkSurveyLogoLayout,
  getPreviewLogoClassName,
  getSurveyCardLogo,
} from "@/modules/brand-kits/lib/logo-placement";
import type { TBrandKitLogoPlacement } from "@/modules/brand-kits/types";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { CardlessPreviewLogo } from "@/modules/ui/components/cardless-preview-logo";
import { ClientLogo } from "@/modules/ui/components/client-logo";
import { MediaBackground } from "@/modules/ui/components/media-background";
import { Modal } from "@/modules/ui/components/preview-survey/components/modal";
import {
  PREVIEW_BOUNDARY_CLASS_NAME,
  previewBoundaryProps,
} from "@/modules/ui/components/preview-survey/lib/containment";
import { ResetProgressButton } from "@/modules/ui/components/reset-progress-button";
import { PreviewAppearanceSwitch } from "@/modules/ui/components/styling-appearance";
import { SurveyInline } from "@/modules/ui/components/survey";
import { BrowserTabTitle } from "./components/browser-tab-title";
import { LinkPreview } from "./components/link-preview";
import { PreviewTypeSwitch } from "./components/preview-type-switch";
import type { TLinkPreviewCard, TThemePreviewType } from "./types";

interface ThemeStylingPreviewSurveyProps {
  survey: TSurvey;
  /** With a kit's look applied (`withBrandKitLook`), it carries the kit's logo placement too. */
  workspace: TWorkspace & { logoPlacement?: TBrandKitLogoPlacement };
  /** `"linkPreview"` only shows something when `linkPreview` is given; otherwise it previews a link survey. */
  previewType: TThemePreviewType;
  setPreviewType: (type: TSurveyType) => void;
  publicDomain: string;
  /** Only the app survey renders dark; the link survey preview stays light (D4). */
  appearance?: TStylingAppearance;
  /** Switches the editor's Light / Dark selection from the preview; without it no switch is shown. */
  onAppearanceChange?: (appearance: TStylingAppearance) => void;
  /**
   * Compiled workspace (+ survey) custom CSS to preview (ENG-3552), e.g. the look & feel page's
   * validated workspace draft. Passed straight to the renderer, which applies CSS from this prop only.
   */
  customCss?: TRendererCustomCss;
  /**
   * The brand kit's logo placement (ENG-7668); the link survey preview follows it. Left out: the
   * workspace's (a kit look applied to it), else top left.
   */
  logoPlacement?: TBrandKitLogoPlacement;
  /**
   * The browser tab a link survey shows (the brand kit editor, ENG-7667): the survey title and the kit's
   * favicon, Formbricks' when `null`. Without it the window bar just says "Preview".
   */
  browserTab?: { title: string; faviconUrl: string | null };
  /**
   * Adds a third option, Link preview (the brand kit editor, ENG-7400): the card a chat app shows for a
   * shared link and the browser tab. `onSelect` switches the caller's `previewType` to `"linkPreview"`.
   */
  linkPreview?: { card: TLinkPreviewCard; onSelect: () => void };
  /**
   * Fills the container's width and height instead of the fixed 700px box at 5/6 width (the brand kit
   * editor, whose preview pane has the whole column). The container must have a height.
   */
  fillContainer?: boolean;
}

const previewParentContainerVariant: Variants = {
  expanded: {
    position: "fixed",
    height: "100%",
    width: "100%",
    backgroundColor: "rgba(0, 0, 0, 0.4)",
    backdropFilter: "blur(15px)",
    left: 0,
    top: 0,
    zIndex: 1040,
    transition: {
      ease: "easeIn",
      duration: 0.001,
    },
  },
  shrink: {
    display: "none",
    position: "fixed",
    backgroundColor: "rgba(0, 0, 0, 0.0)",
    backdropFilter: "blur(0px)",
    transition: {
      duration: 0,
    },
    zIndex: -1,
  },
};

/** The preview box's size: the fixed 700px box at 5/6 width, or the whole container (`fillContainer`). */
const getPreviewSize = (fillContainer: boolean) =>
  fillContainer
    ? {
        box: "min-h-0 w-full flex-1",
        screen: "min-h-0 w-full flex-1",
        // Ends 4rem early so the Light / Dark switch clears the support chat launcher in the corner.
        width: "w-full pr-16",
        shrink: { width: ["100%"], height: ["auto"] },
      }
    : {
        box: "h-[700px] w-5/6 shadow-xl",
        screen: "w-5/6 shadow-xl",
        width: "w-5/6",
        shrink: { width: ["83.33%"], height: ["700px"] },
      };

export const ThemeStylingPreviewSurvey = ({
  survey,
  workspace,
  previewType,
  setPreviewType,
  publicDomain,
  appearance = "light",
  onAppearanceChange,
  customCss,
  logoPlacement,
  browserTab,
  linkPreview,
  fillContainer = false,
}: Readonly<ThemeStylingPreviewSurveyProps>) => {
  const [isFullScreenPreview] = useState(false);
  const [previewPosition] = useState("relative");
  const ContentRef = useRef<HTMLDivElement | null>(null);
  const [shrink] = useState(false);
  const { workspaceOverwrites } = survey || {};
  const { t } = useTranslation();
  const isAppSurvey = previewType === "app"; // Moved up
  const isLinkPreview = previewType === "linkPreview" && linkPreview !== undefined;

  const previewSize = getPreviewSize(fillContainer);
  const previewScreenVariants: Variants = {
    expanded: {
      right: "5%",
      bottom: "10%",
      top: "12%",
      width: "40%",
      position: "fixed",
      height: "80%",
      zIndex: 1050,
      boxShadow: "0px 4px 5px 4px rgba(169, 169, 169, 0.25)",
      transition: {
        ease: "easeInOut",
        duration: shrink ? 0.3 : 0,
      },
    },
    expanded_with_fixed_positioning: {
      zIndex: 1050,
      position: "fixed",
      top: "5%",
      right: "5%",
      bottom: "10%",
      width: "90%",
      height: "90%",
      transition: {
        ease: "easeOut",
        duration: 0.4,
      },
    },
    shrink: previewSize.shrink,
  };

  const { placement: surveyPlacement } = workspaceOverwrites || {};
  const { clickOutsideClose: surveyClickOutsideClose } = workspaceOverwrites || {};

  const placement = surveyPlacement || workspace.placement;
  const {
    overlay,
    color: overlayColor,
    opacity: overlayOpacity,
  } = resolveOverlayAppearance(workspaceOverwrites, workspace);
  const clickOutsideClose = surveyClickOutsideClose ?? workspace.clickOutsideClose;

  const highlightBorderColor = workspace.styling.highlightBorderColor?.light;
  // Bumped to force the preview to remount and start over. A counter rather than `Date.now()`: the
  // key only has to differ from the previous one, and reading the clock during render is impure —
  // it would also make the rendered key differ between the server pass and hydration (ENG-2366).
  const [surveyFormKey, setSurveyFormKey] = useState(0);

  const resetQuestionProgress = () => {
    setSurveyFormKey((previousKey) => previousKey + 1);
  };

  // The Look & Feel preview survey carries no styling of its own, so this is the workspace styling.
  const styling = useMemo(
    () =>
      resolveSurveyLook({ kit: { styling: workspace.styling }, survey: { styling: survey.styling } }).styling,
    [workspace.styling, survey.styling]
  );

  const isCardless = styling.cardArrangement?.linkSurveys === "cardless";
  const linkSurveyCardMaxWidth = getLinkSurveyCardMaxWidth(styling.linkSurveyCardWidth);
  const resolvedLogoPlacement = logoPlacement ?? workspace.logoPlacement;
  const logoLayout = getLinkSurveyLogoLayout(resolvedLogoPlacement, { isCardless });
  const cardLogo = getSurveyCardLogo({
    placement: resolvedLogoPlacement,
    styling: { isLogoHidden: workspace.styling.isLogoHidden },
    kitLogo: workspace.logo,
    isCardless,
    alt: t("workspace.surveys.edit.company_logo"),
  });
  const isLogoAbovePreview = !workspace.styling.isLogoHidden && !logoLayout.onCard;

  // Create a unique key that includes both timestamp and preview type
  // This ensures the survey remounts when switching between app and link
  const surveyKey = `${previewType}-${surveyFormKey}`;

  const scrollToEditLogoSection = () => {
    const editLogoSection = document.getElementById("edit-logo");
    if (editLogoSection) {
      editLogoSection.scrollIntoView({ behavior: "smooth" });
    }
  };

  // Cardless surveys span the full width; card-based surveys are capped to the configured width.
  const cardMaxWidthStyle = isCardless ? undefined : { maxWidth: linkSurveyCardMaxWidth };
  const linkPreviewLogoOffsetClass = isLogoAbovePreview && !isFullScreenPreview ? "mt-12" : "";

  const renderAppPreview = () => (
    <Modal
      isOpen
      placement={placement}
      clickOutsideClose={clickOutsideClose}
      overlay={overlay}
      overlayColor={overlayColor}
      overlayOpacity={overlayOpacity}
      previewMode="desktop"
      background={
        appearance === "dark"
          ? resolveDarkColors(workspace.styling).cardBackgroundColor
          : workspace.styling.cardBackgroundColor?.light
      }
      borderRadius={workspace.styling.roundness ?? 8}>
      <Fragment key={surveyKey}>
        <SurveyInline
          appUrl={publicDomain}
          isPreviewMode={true}
          customCss={customCss}
          survey={toJsWorkspaceStateSurvey({ ...survey, type: "app" })}
          appearance={appearance}
          isBrandingEnabled={workspace.inAppSurveyBranding}
          isRedirectDisabled={true}
          onFileUpload={async (file) => file.name}
          styling={styling}
          pageFont={styling.pageFont === true}
          isCardBorderVisible={!highlightBorderColor}
          languageCode="default"
        />
      </Fragment>
    </Modal>
  );

  const renderLinkPreview = () => (
    <MediaBackground
      surveyType={survey.type}
      styling={styling}
      ContentRef={ContentRef as React.MutableRefObject<HTMLDivElement> | null}
      isEditorView
      useNaturalHeight={isCardless}>
      <div
        className={cn(
          "flex w-full justify-center",
          isCardless ? "h-full min-h-0 flex-1 flex-col items-stretch overflow-hidden" : "h-full items-center"
        )}>
        {isLogoAbovePreview && !isCardless && (
          <button
            type="button"
            className={cn("absolute", getPreviewLogoClassName(logoLayout.align))}
            onClick={scrollToEditLogoSection}>
            <ClientLogo
              workspaceLogo={workspace.logo ?? null}
              workspaceId={workspace.id}
              previewSurvey
              disableLinks
              // In flow, so the button takes the logo's width and center or end alignment lands right.
              position="inline"
            />
          </button>
        )}
        <div
          className={cn(
            "w-full",
            isCardless
              ? "flex min-h-0 w-full flex-1 flex-col"
              : cn(linkPreviewLogoOffsetClass, "z-0 mx-auto overflow-hidden rounded-lg p-4")
          )}
          style={cardMaxWidthStyle}>
          <div
            key={surveyKey}
            className={cn("flex min-h-0 w-full flex-1 flex-col", !isCardless && "justify-center")}>
            <SurveyInline
              appUrl={publicDomain}
              isPreviewMode={true}
              customCss={customCss}
              survey={toJsWorkspaceStateSurvey({ ...survey, type: "link" })}
              isBrandingEnabled={workspace.linkSurveyBranding}
              isRedirectDisabled={true}
              onFileUpload={async (file) => file.name}
              responseCount={42}
              styling={styling}
              showCardlessPreviewLogoSlot={!workspace.styling?.isLogoHidden}
              cardLogo={cardLogo}
              languageCode="default"
            />
          </div>
        </div>
      </div>
    </MediaBackground>
  );

  let previewScreenState = "shrink";
  if (isFullScreenPreview) {
    previewScreenState = previewPosition === "relative" ? "expanded" : "expanded_with_fixed_positioning";
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-full w-full flex-col items-center justify-items-center overflow-hidden">
        <motion.div
          variants={previewParentContainerVariant}
          className="fixed hidden h-[95%] w-5/6"
          animate={isFullScreenPreview ? "expanded" : "shrink"}
        />
        {isLinkPreview ? (
          // Same box as the survey preview, so switching options doesn't move the switch below it.
          <div
            className={cn(
              "relative z-10 flex rounded-lg border border-slate-300 bg-slate-50",
              previewSize.box
            )}>
            <LinkPreview card={linkPreview.card} />
          </div>
        ) : (
          <motion.div
            layout
            variants={previewScreenVariants}
            animate={previewScreenState}
            className={cn(
              "relative z-10 flex flex-col rounded-lg border border-slate-300",
              previewSize.screen,
              isAppSurvey ? "bg-slate-200" : "overflow-y-auto bg-white"
            )}>
            <div className="flex h-auto w-full items-center rounded-t-lg bg-slate-100 py-2">
              <div className="ml-6 flex gap-x-2">
                <div className="size-3 rounded-full bg-red-500"></div>
                <div className="size-3 rounded-full bg-amber-500"></div>
                <div className="size-3 rounded-full bg-emerald-500"></div>
              </div>
              <div className="ml-4 flex w-full justify-between font-mono text-sm text-slate-400">
                <BrowserTabTitle isAppSurvey={isAppSurvey} browserTab={browserTab} />

                <div className="flex items-center">
                  <ResetProgressButton onClick={resetQuestionProgress} />
                </div>
              </div>
            </div>
            {/* The trusted box the survey is contained in, below the chrome and its controls. */}
            <div
              {...previewBoundaryProps}
              className={cn("flex min-h-0 w-full flex-1 flex-col rounded-b-lg", PREVIEW_BOUNDARY_CLASS_NAME)}>
              {isAppSurvey ? renderAppPreview() : renderLinkPreview()}
            </div>
          </motion.div>
        )}

        {isCardless && !isLinkPreview && !workspace.styling?.isLogoHidden && (
          <CardlessPreviewLogo
            workspaceLogo={workspace.logo ?? null}
            workspaceId={workspace.id}
            mountKey={surveyKey}
            onLogoClick={scrollToEditLogoSection}
            align={logoLayout.align}
          />
        )}

        {/* Survey type on the left, Light / Dark on the right; it wraps below when the pane is narrow. */}
        <div className={cn("mt-2 flex flex-wrap items-center justify-between gap-2", previewSize.width)}>
          <PreviewTypeSwitch
            selected={previewType}
            appearance={appearance}
            setPreviewType={setPreviewType}
            onSelectLinkPreview={linkPreview?.onSelect}
          />

          {onAppearanceChange && (
            <PreviewAppearanceSwitch appearance={appearance} onChange={onAppearanceChange} />
          )}
        </div>
      </div>
    </MotionConfig>
  );
};
