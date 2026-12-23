"use client";

import {
  BarChart2Icon,
  CheckIcon,
  ChevronDownIcon,
  EyeOffIcon,
  HeartHandshakeIcon,
  LayoutTemplateIcon,
  LogOutIcon,
  MegaphoneIcon,
  SmileIcon,
  ThumbsUpIcon,
  TrendingUpIcon,
  UsersIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import posthog from "posthog-js";
import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TSurveyType } from "@formbricks/types/surveys/types";
import type { TTemplateRole } from "@formbricks/types/templates";
import type { TUserLocale } from "@formbricks/types/user";
import { templates } from "@/app/lib/templates";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { CreateWithAIDialog } from "@/modules/survey/components/template-list/components/create-with-ai-dialog";
import {
  useCreateSurveyFromTemplate,
  useIsCreatingSurveyFromTemplate,
} from "@/modules/survey/components/template-list/hooks/use-create-survey-from-template";
import { getRoleMapping } from "@/modules/survey/components/template-list/lib/utils";
import { useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import { AiIcon } from "@/modules/ui/components/ai";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

const HIDDEN_COOKIE = "featured_templates_hidden";
const HIDDEN_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

const ROLE_ICONS: Record<TTemplateRole, LucideIcon> = {
  productManager: BarChart2Icon,
  customerSuccess: HeartHandshakeIcon,
  marketing: MegaphoneIcon,
  sales: TrendingUpIcon,
  peopleManager: UsersIcon,
};

const ROLE_COLORS: Record<TTemplateRole, string> = {
  productManager: "text-blue-500",
  customerSuccess: "text-violet-500",
  marketing: "text-orange-500",
  sales: "text-emerald-500",
  peopleManager: "text-pink-500",
};

type TDefaultTemplate = { id: string; icon: LucideIcon; title: string; description: string };

interface FeaturedTemplatesProps {
  workspace: TWorkspaceWithoutCustomCss;
  locale: TUserLocale;
  isAIAvailable: boolean;
  aiUnavailableReason?: TAIUnavailableReason;
}

export const FeaturedTemplates = ({
  workspace,
  locale,
  isAIAvailable,
  aiUnavailableReason,
}: Readonly<FeaturedTemplatesProps>) => {
  const { t } = useTranslation();

  const defaultTemplates: TDefaultTemplate[] = [
    {
      id: "nps",
      icon: SmileIcon,
      title: t("workspace.surveys.featured_templates.nps_title"),
      description: t("workspace.surveys.featured_templates.nps_description"),
    },
    {
      id: "csat",
      icon: ThumbsUpIcon,
      title: t("workspace.surveys.featured_templates.csat_title"),
      description: t("workspace.surveys.featured_templates.csat_description"),
    },
    {
      id: "churn-survey",
      icon: LogOutIcon,
      title: t("workspace.surveys.featured_templates.churn_title"),
      description: t("workspace.surveys.featured_templates.churn_description"),
    },
  ];

  const router = useRouter();
  const { createSurvey: createSurveyFromTemplate } = useCreateSurveyFromTemplate();
  const isCreatingFromTemplate = useIsCreatingSurveyFromTemplate();
  const openSurveyEditor = useOpenSurveyEditor();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState<TTemplateRole | null>(null);
  const [isAIDialogOpen, setIsAIDialogOpen] = useState(false);
  const [isHidden, setIsHidden] = useState(false);

  useEffect(() => {
    if (document.cookie.split("; ").includes(`${HIDDEN_COOKIE}=true`)) {
      // eslint-disable-next-line react/set-state-in-effect -- document.cookie is only readable on the client; the server renders the templates
      setIsHidden(true);
    }
  }, []);

  const handleHide = () => {
    document.cookie = `${HIDDEN_COOKIE}=true; path=/; max-age=${HIDDEN_COOKIE_MAX_AGE}; SameSite=Lax`;
    posthog.capture("featured_templates_hidden");
    setIsHidden(true);
  };

  const roleMapping = useMemo(() => getRoleMapping(t), [t]);

  const roleFilteredTemplates = useMemo(() => {
    if (!selectedRole) return null;
    return templates(t)
      .filter((tmpl) => tmpl.role === selectedRole)
      .slice(0, 4);
  }, [selectedRole, t]);

  const surveyType: TSurveyType =
    workspace.config.channel === "website" ? "app" : (workspace.config.channel ?? "link");

  const handleUse = async (templateId: string) => {
    posthog.capture("featured_template_used", {
      template_id: templateId,
      role_filter: selectedRole,
      survey_type: surveyType,
      source: selectedRole ? "role_filtered" : "default",
    });
    setLoadingId(templateId);
    try {
      const survey = await createSurveyFromTemplate({
        workspaceId: workspace.id,
        templateId,
        source: "catalog",
        surveyType,
        defaultLanguage: locale,
      });
      openSurveyEditor({ workspaceId: workspace.id, surveyId: survey.id });
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      setLoadingId(null);
    }
  };

  const selectedRoleLabel = selectedRole
    ? roleMapping.find((r) => r.value === selectedRole)?.label
    : t("common.all_roles");

  const browseAllHref = selectedRole
    ? `/workspaces/${workspace.id}/surveys/templates?role=${selectedRole}`
    : `/workspaces/${workspace.id}/surveys/templates`;

  const cardClass =
    "relative flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-white p-5 text-center shadow-sm transition-transform duration-150 hover:scale-[1.02] hover:border-slate-300 disabled:opacity-60";

  if (isHidden) return null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <span className="text-sm text-slate-500">
            {t("workspace.surveys.featured_templates.templates_for")}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 text-sm font-medium text-slate-700 hover:text-slate-900">
                {selectedRoleLabel}
                <ChevronDownIcon className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => setSelectedRole(null)}>
                <span className="flex w-full items-center justify-between gap-6">
                  {t("common.all_roles")}
                  {selectedRole === null && <CheckIcon className="size-3.5 text-slate-500" />}
                </span>
              </DropdownMenuItem>
              {roleMapping.map((role) => {
                const RoleIcon = ROLE_ICONS[role.value];
                const roleColor = ROLE_COLORS[role.value];
                return (
                  <DropdownMenuItem key={role.value} onSelect={() => setSelectedRole(role.value)}>
                    <span className="flex w-full items-center justify-between gap-6">
                      <span className="flex items-center gap-2">
                        <RoleIcon className={`size-3.5 ${roleColor}`} />
                        {role.label}
                      </span>
                      {selectedRole === role.value && <CheckIcon className="size-3.5 text-slate-500" />}
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <TooltipRenderer
          tooltipContent={t("workspace.surveys.featured_templates.hide")}
          triggerClass="flex shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={handleHide}
            aria-label={t("workspace.surveys.featured_templates.hide")}
            className="shrink-0 text-slate-400 hover:text-slate-600">
            <EyeOffIcon className="size-4" />
          </Button>
        </TooltipRenderer>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {!selectedRole && (
          <button
            type="button"
            disabled={isCreatingFromTemplate}
            onClick={() => setIsAIDialogOpen(true)}
            className={cardClass}>
            <AiIcon size="lg" />
            <div>
              <p className="text-sm font-medium text-slate-800">
                {t("workspace.surveys.ai_create.create_with_ai")}
              </p>
              <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">
                {t("workspace.surveys.ai_create.create_with_ai_description")}
              </p>
            </div>
          </button>
        )}

        {roleFilteredTemplates
          ? roleFilteredTemplates.map((tmpl) => {
              const RoleIcon = ROLE_ICONS[tmpl.role as TTemplateRole] ?? BarChart2Icon;
              const roleColor = ROLE_COLORS[tmpl.role as TTemplateRole] ?? "text-slate-400";
              const isLoading = loadingId === tmpl.id;
              return (
                <button
                  key={tmpl.id}
                  type="button"
                  disabled={!!loadingId}
                  onClick={() => handleUse(tmpl.id)}
                  className={cardClass}>
                  {isLoading ? (
                    <div className="flex h-12 w-12 items-center justify-center">
                      <LoadingSpinner />
                    </div>
                  ) : (
                    <RoleIcon className={`size-12 ${roleColor}`} strokeWidth={1} absoluteStrokeWidth />
                  )}
                  <div>
                    <p className="text-sm font-medium text-slate-800">{tmpl.name}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{tmpl.description}</p>
                  </div>
                </button>
              );
            })
          : defaultTemplates.map(({ id, icon: Icon, title, description }) => {
              const isLoading = loadingId === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={!!loadingId}
                  onClick={() => handleUse(id)}
                  className={cardClass}>
                  {isLoading ? (
                    <div className="flex h-12 w-12 items-center justify-center">
                      <LoadingSpinner />
                    </div>
                  ) : (
                    <Icon className="size-12 text-slate-600" strokeWidth={1} absoluteStrokeWidth />
                  )}
                  <div>
                    <p className="text-sm font-medium text-slate-800">{title}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{description}</p>
                  </div>
                </button>
              );
            })}

        <button
          type="button"
          onClick={() => router.push(browseAllHref)}
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center shadow-sm transition-transform duration-150 hover:scale-[1.02] hover:border-slate-400">
          <LayoutTemplateIcon className="size-12 text-slate-400" strokeWidth={1} absoluteStrokeWidth />
          <p className="text-sm font-medium text-slate-500">
            {t("workspace.surveys.featured_templates.see_all_templates")}
          </p>
        </button>
      </div>

      <CreateWithAIDialog
        workspaceId={workspace.id}
        language={locale}
        isAIAvailable={isAIAvailable}
        aiUnavailableReason={aiUnavailableReason}
        open={isAIDialogOpen}
        onOpenChange={setIsAIDialogOpen}
      />
    </div>
  );
};
