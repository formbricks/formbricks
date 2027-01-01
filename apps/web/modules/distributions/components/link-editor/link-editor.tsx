"use client";

import { ZapIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { PatchDistributionRequestZodType } from "@formbricks/api-v3-schemas";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { actionToast } from "@/modules/ui/components/action-toast";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { EditorMenuBar } from "@/modules/ui/components/editor-menu-bar";
import { LinkPreview } from "@/modules/ui/components/link-preview";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";
import { useBeforeUnloadPrompt } from "@/modules/ui/hooks/use-before-unload-prompt";
import { useDraftAutosave } from "../../hooks/use-draft-autosave";
import { useLinkEditorWrites } from "../../hooks/use-link-editor";
import type { TDistribution } from "../../lib/api-client";
import type { TEditorLayout } from "../../lib/editor-layout";
import { DISTRIBUTION_NAME_MAX } from "../../lib/limits";
import {
  type TLinkChecks,
  type TLinkEditorForm,
  buildLinkPatch,
  getLinkFormIssues,
  isStricterThanOpenSurveyLink,
  toLinkEditorForm,
} from "../../lib/link-editor-form";
import { getDistributionEditorBackPath, getDistributionPath } from "../../lib/paths";
import { EmailEmbedPreview } from "../embed-preview/email-embed-preview";
import { WebsiteEmbedPreview } from "../embed-preview/website-embed-preview";
import { QrCodeCard } from "../qr-code-card";
import { AutosaveNote } from "./autosave-note";
import { FinishLaterPanel } from "./finish-later-panel";
import { PrettyUrlPanel } from "./pretty-url-panel";
import { ProtectionPanel } from "./protection-panel";
import { ShareCardPanel } from "./share-card-panel";
import { WhoMayAnswerPanel } from "./who-may-answer-panel";

const isApiErrorCode = (error: unknown, code: string): boolean =>
  error instanceof V3ApiError && error.code === code;

export interface LinkEditorProps {
  workspaceId: string;
  surveyName: string;
  initialDistribution: TDistribution;
  /** The stored PIN, which the API never returns; null when there is none or the member can't edit. */
  initialPin: string | null;
  /** Which cards and preview the distribution's type gets (`getEditorLayout`). */
  layout: TEditorLayout;
  /** The survey's Survey link, to say when it undoes this Link's checks; null when editing it. */
  surveyLink: (TLinkChecks & { id: string; status: TDistribution["status"] }) | null;
  languages: { defaultLanguage: string; otherLanguages: string[] };
  preview: {
    fallback: { title: string; description: string };
    brandColor?: string;
    faviconUrl: string | null;
    /** The brand kit's link preview image, shown while the share card has none. */
    kitImageUrl: string | null;
    domain: string;
  };
  /** Shows the survey in a Website embed's preview while the embed is a draft. */
  draftPreviewToken: string;
  publicDomain: string;
  /** The signed-in user's address: an Email embed's Send preview goes there. */
  userEmail: string;
  isPrettyUrlAvailable: boolean;
  isStorageConfigured: boolean;
  isSpamProtectionAllowed: boolean;
  isReadOnly: boolean;
}

/**
 * The Link editor (spec "UI", mock screens 3, 4, 7, 8 and 7b). A Draft saves on its own and goes live with
 * Publish. Edits to a Link that is already out (active or paused) reach its address only on Save changes,
 * and leaving with unsaved edits asks first. The Survey link opens here too. QR codes, Social posts and
 * Website and Email embeds use the same editor with the cards their `layout` names (mock screens 9, 10, 11
 * and 11b).
 */
export const LinkEditor = ({
  workspaceId,
  surveyName,
  initialDistribution,
  initialPin,
  layout,
  surveyLink,
  languages,
  preview,
  draftPreviewToken,
  publicDomain,
  userEmail,
  isPrettyUrlAvailable,
  isStorageConfigured,
  isSpamProtectionAllowed,
  isReadOnly,
}: Readonly<LinkEditorProps>) => {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { distribution, ...writes } = useLinkEditorWrites(initialDistribution);
  const [form, setForm] = useState<TLinkEditorForm>(() =>
    toLinkEditorForm({ distribution: initialDistribution, savedPin: initialPin })
  );
  const [savedPin, setSavedPin] = useState(initialPin);
  const [cardLanguage, setCardLanguage] = useState(languages.defaultLanguage);
  const [showIssues, setShowIssues] = useState(false);
  const [isProtectionOpen, setIsProtectionOpen] = useState(true);
  const [isPrettyUrlOpen, setIsPrettyUrlOpen] = useState(true);
  // The pretty URL the server last refused as taken: its field says so until it is changed.
  const [takenSlug, setTakenSlug] = useState<string | null>(null);
  const lastSaveError = useRef<unknown>(null);
  const [pendingAccess, setPendingAccess] = useState<TLinkEditorForm["access"] | null>(null);
  const [isLeaveDialogOpen, setIsLeaveDialogOpen] = useState(false);

  const isDraft = distribution.status === "draft";
  const isArchived = distribution.status === "archived";
  const canSave = !isReadOnly && !isArchived;
  const patch = buildLinkPatch(form, { distribution, savedPin }, languages.defaultLanguage);
  const hasUnsavedChanges = Object.keys(patch).length > 0;
  const issues = getLinkFormIssues(form);
  const backHref = getDistributionEditorBackPath(workspaceId, distribution);
  const fallbackError = t("common.something_went_wrong_please_try_again");
  const issueMessage = issues.includes("name_missing")
    ? t("workspace.surveys.distributions.name_required")
    : t("workspace.surveys.distributions.editor.pin_invalid");

  // Someone else saved it since this editor loaded it: the save would overwrite what they did, so the
  // server refused it. Reloading shows theirs; the edits here are lost.
  const toastChangedSinceOpened = () =>
    actionToast.error(t("workspace.surveys.distributions.editor.changed_since_opened"), {
      id: "distribution-changed-since-opened",
      duration: Infinity,
      action: { label: t("common.reload_page"), onClick: () => globalThis.location.reload() },
    });

  const savePatch = async (sent: PatchDistributionRequestZodType) => {
    try {
      const saved = await writes.save.mutateAsync(sent);
      if (sent.pin !== undefined) setSavedPin(sent.pin);
      return saved;
    } catch (error) {
      lastSaveError.current = error;
      if (isApiErrorCode(error, "conflict")) toastChangedSinceOpened();
      if (isApiErrorCode(error, "distribution_slug_taken") && sent.slug) {
        setTakenSlug(sent.slug);
        setIsPrettyUrlOpen(true);
      }
      throw error;
    }
  };
  const autosave = useDraftAutosave({
    enabled: isDraft && canSave,
    patch,
    isBlocked: issues.length > 0,
    save: savePatch,
  });

  useBeforeUnloadPrompt(() => hasUnsavedChanges, { enabled: canSave });

  const update = (change: Partial<TLinkEditorForm>) => setForm((current) => ({ ...current, ...change }));

  // On a live Link, people may be answering through it right now: changing who may answer asks first.
  const changeAccess = (access: TLinkEditorForm["access"]) => {
    if (access === form.access) return;
    if (distribution.status === "active") setPendingAccess(access);
    else update({ access });
  };

  // A refused save or publish shows the field it was refused for, also when its panel is folded.
  const refuseIssues = (): boolean => {
    setShowIssues(true);
    if (issues.length === 0) return false;
    if (issues.includes("pin_invalid")) setIsProtectionOpen(true);
    toast.error(issueMessage);
    return true;
  };

  const publish = async () => {
    if (refuseIssues()) return;
    // A draft is published as stored, so its last edits are saved first.
    if (!(await autosave.flush())) {
      // A change made elsewhere has its own message, with Reload.
      if (isApiErrorCode(lastSaveError.current, "conflict")) return;
      toast.error(
        isApiErrorCode(lastSaveError.current, "distribution_slug_taken")
          ? t("workspace.surveys.distributions.editor.slug_taken")
          : t("workspace.surveys.distributions.editor.publish_needs_save")
      );
      return;
    }
    writes.publish.mutate(undefined, {
      onSuccess: () => toast.success(t("workspace.surveys.distributions.editor.toast_published")),
      onError: (error) => toast.error(getV3ApiErrorMessage(error, fallbackError)),
    });
  };

  const saveChanges = () => {
    if (refuseIssues()) return;
    savePatch(patch)
      .then(() => toast.success(t("workspace.surveys.distributions.editor.toast_saved")))
      .catch((error: unknown) => {
        if (isApiErrorCode(error, "conflict")) return;
        toast.error(
          isApiErrorCode(error, "distribution_slug_taken")
            ? t("workspace.surveys.distributions.editor.slug_taken")
            : getV3ApiErrorMessage(error, fallbackError)
        );
      });
  };

  // A draft stores itself on the way out; a live Link's edits are dropped only once the author says so.
  const leave = async () => {
    if (isDraft && canSave && (await autosave.flush())) {
      router.push(backHref);
      return;
    }
    if (canSave && hasUnsavedChanges) setIsLeaveDialogOpen(true);
    else router.push(backHref);
  };

  const linkChecks: TLinkChecks = {
    access: form.access,
    hasPin: form.pinEnabled,
    isVerifyEmailEnabled: form.isVerifyEmailEnabled,
    recaptchaEnabled: form.recaptcha.enabled,
  };
  const isUndoneBySurveyLink = surveyLink !== null && isStricterThanOpenSurveyLink(linkChecks, surveyLink);
  const pinError =
    issues.includes("pin_invalid") && (showIssues || form.pin !== "" || savedPin !== null)
      ? t("workspace.surveys.distributions.editor.pin_invalid")
      : null;
  const slugError =
    form.slug !== "" && form.slug === takenSlug
      ? t("workspace.surveys.distributions.editor.slug_taken")
      : null;
  const isBusy = writes.save.isPending || writes.publish.isPending;

  return (
    <div className="flex h-full flex-col">
      <EditorMenuBar
        back={{ onClick: () => void leave() }}
        prefix={surveyName}
        nameInputProps={{
          value: form.name,
          onChange: (event) => update({ name: event.target.value }),
          "aria-label": t("workspace.surveys.distributions.editor.name_label"),
          "aria-invalid": (showIssues && issues.includes("name_missing")) || undefined,
          maxLength: DISTRIBUTION_NAME_MAX,
          disabled: !canSave,
        }}>
        <StatusBadge status={distribution.status} />
        {canSave && isDraft && (
          <>
            <AutosaveNote
              state={autosave.state}
              error={autosave.error ? getV3ApiErrorMessage(autosave.error, fallbackError) : null}
              blockedReason={issueMessage}
            />
            <Button
              size="sm"
              onClick={() => void publish()}
              loading={writes.publish.isPending}
              disabled={isBusy}>
              <ZapIcon />
              {t("workspace.surveys.distributions.editor.publish")}
            </Button>
          </>
        )}
        {canSave && !isDraft && (
          <Button
            size="sm"
            onClick={saveChanges}
            loading={writes.save.isPending}
            disabled={!hasUnsavedChanges}>
            {t("common.save_changes")}
          </Button>
        )}
      </EditorMenuBar>

      {/* Too narrow for two columns, the preview, code or QR code follows the settings and all of it scrolls
          as one page (ENG-8462). */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        {/* `relative`: absolutely positioned content (sr-only text) stays inside the scroll box. */}
        <div className="relative w-full shrink-0 space-y-4 border-slate-200 bg-slate-50 p-5 lg:w-[30rem] lg:overflow-y-auto lg:border-r xl:w-[34rem]">
          {!canSave && (
            <Alert variant="info" alertRole="status">
              <AlertDescription>
                {isArchived
                  ? t("workspace.surveys.distributions.editor.archived_read_only")
                  : t("workspace.surveys.distributions.editor.member_read_only")}
              </AlertDescription>
            </Alert>
          )}
          {isUndoneBySurveyLink && (
            <Alert variant="warning" alertRole="status">
              <AlertDescription>
                {t("workspace.surveys.distributions.editor.survey_link_still_open")}{" "}
                {/* A new tab, so unsaved edits stay here. */}
                <Link
                  href={getDistributionPath(workspaceId, distribution.surveyId, surveyLink.id)}
                  target="_blank"
                  className="font-medium underline">
                  {t("workspace.surveys.distributions.editor.open_survey_link")}
                </Link>
              </AlertDescription>
            </Alert>
          )}
          <fieldset disabled={!canSave} className="space-y-4">
            {layout.whoMayAnswer && <WhoMayAnswerPanel access={form.access} onChange={changeAccess} />}
            <ProtectionPanel
              value={form}
              onChange={update}
              isInviteOnly={form.access === "invite_only"}
              savedPin={savedPin}
              isPinHidden={isReadOnly && distribution.hasPin}
              pinError={pinError}
              open={isProtectionOpen}
              onOpenChange={setIsProtectionOpen}
              isSpamProtectionAllowed={isSpamProtectionAllowed}
              disabled={!canSave}
            />
            <FinishLaterPanel
              value={form.finishLater}
              onChange={(finishLater) => update({ finishLater })}
              hasInvites={layout.whoMayAnswer}
              isInviteOnly={form.access === "invite_only"}
              disabled={!canSave}
            />
            {layout.shareCard && (
              <ShareCardPanel
                value={form.shareCard}
                onChange={(shareCard) => update({ shareCard })}
                language={cardLanguage}
                onLanguageChange={setCardLanguage}
                languages={languages}
                fallback={preview.fallback}
                workspaceId={workspaceId}
                distributionId={distribution.id}
                isStorageConfigured={isStorageConfigured}
                locale={i18n.resolvedLanguage ?? i18n.language ?? "en-US"}
                disabled={!canSave}
              />
            )}
            {layout.prettyUrl && isPrettyUrlAvailable && (
              <PrettyUrlPanel
                slug={form.slug}
                error={slugError}
                open={isPrettyUrlOpen}
                onOpenChange={setIsPrettyUrlOpen}
                onChange={(slug) => update({ slug })}
                publicDomain={publicDomain}
              />
            )}
          </fieldset>
        </div>

        <aside className="min-w-0 flex-auto shrink-0 border-t border-slate-200 bg-slate-100/70 lg:flex-1 lg:shrink lg:border-t-0">
          {layout.preview === "qr_code" && (
            <div className="flex h-full w-full items-start justify-center overflow-y-auto p-6">
              <QrCodeCard link={distribution.link} name={form.name} />
            </div>
          )}
          {layout.preview === "link_preview" && (
            <LinkPreview
              shareCard={{
                title: form.shareCard.title[cardLanguage],
                description: form.shareCard.description[cardLanguage],
                imageUrl: form.shareCard.ogImage || preview.kitImageUrl,
              }}
              fallback={preview.fallback}
              brandColor={preview.brandColor}
              domain={preview.domain}
              faviconUrl={preview.faviconUrl}
            />
          )}
          {(layout.preview === "website_embed" || layout.preview === "email_embed") && (
            <div className="h-full overflow-y-auto p-4">
              {layout.preview === "website_embed" ? (
                <WebsiteEmbedPreview
                  link={distribution.link}
                  status={distribution.status}
                  draftPreviewToken={draftPreviewToken}
                />
              ) : (
                <EmailEmbedPreview
                  surveyId={distribution.surveyId}
                  distributionId={distribution.id}
                  userEmail={userEmail}
                  status={distribution.status}
                />
              )}
            </div>
          )}
        </aside>
      </div>

      <ConfirmationModal
        open={pendingAccess !== null}
        setOpen={(open) => {
          if (!open) setPendingAccess(null);
        }}
        title={t("workspace.surveys.distributions.editor.change_access_title")}
        description={
          pendingAccess === "invite_only"
            ? t("workspace.surveys.distributions.editor.change_access_to_invite_only")
            : t("workspace.surveys.distributions.editor.change_access_to_anyone")
        }
        body={null}
        buttonText={t("workspace.surveys.distributions.editor.change_access_confirm")}
        onConfirm={() => {
          if (pendingAccess) update({ access: pendingAccess });
          setPendingAccess(null);
        }}
      />
      <AlertDialog
        open={isLeaveDialogOpen}
        setOpen={setIsLeaveDialogOpen}
        headerText={t("workspace.surveys.distributions.editor.unsaved_changes_title")}
        mainText={
          isDraft
            ? t("workspace.surveys.distributions.editor.unsaved_changes_description_draft")
            : t("workspace.surveys.distributions.editor.unsaved_changes_description")
        }
        confirmBtnLabel={t("workspace.surveys.distributions.editor.keep_editing")}
        declineBtnLabel={t("workspace.surveys.distributions.editor.discard_changes")}
        declineBtnVariant="destructive"
        onDecline={() => {
          setIsLeaveDialogOpen(false);
          router.push(backHref);
        }}
      />
    </div>
  );
};
