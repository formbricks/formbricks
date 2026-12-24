import { type Dispatch, type SetStateAction } from "react";
import { ActionClass, OrganizationRole } from "@formbricks/database/prisma-browser";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TSegment } from "@formbricks/types/segment";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { TargetingCard } from "@/modules/ee/contacts/segments/components/targeting-card";
import type { TSurveyLinkedCreative } from "@/modules/ee/creatives/lib/survey-side";
import { getCreativeOpenedMode, getPopupsShowingSurvey } from "@/modules/ee/creatives/lib/survey-side";
import { SurveyRetentionCard } from "@/modules/ee/data-retention/components/survey/survey-retention-card";
import type { TSurveyDataRetentionContext } from "@/modules/ee/data-retention/types";
import { QuotasCard } from "@/modules/ee/quotas/components/quotas-card";
import { TTeamPermission } from "@/modules/ee/teams/workspace-teams/types/team";
import { CustomHeadScriptsCard } from "@/modules/survey/editor/components/custom-head-scripts-card";
import { useHistoryRevision } from "@/modules/survey/editor/components/history-revision-context";
import { HowToSendCard } from "@/modules/survey/editor/components/how-to-send-card";
import { RecontactOptionsCard } from "@/modules/survey/editor/components/recontact-options-card";
import { ResponseOptionsCard } from "@/modules/survey/editor/components/response-options-card";
import { SurveyPlacementCard } from "@/modules/survey/editor/components/survey-placement-card";
import { TargetingNoDirectoryCard } from "@/modules/survey/editor/components/targeting-no-directory-card";
import { TargetingUpsellCard } from "@/modules/survey/editor/components/targeting-upsell-card";
import { WhenToSendCard } from "@/modules/survey/editor/components/when-to-send-card";
import { type TSurveySchedulingConfig } from "@/modules/survey/scheduling/lib/config";
import type { TSharedSegmentEdit } from "../lib/shared-segment-edit";

interface SettingsViewProps {
  localSurvey: TSurvey;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  actionClasses: ActionClass[];
  contactAttributeKeys: TContactAttributeKey[];
  segments: TSegment[];
  responseCount: number;
  finishedResponseCount: number;
  membershipRole?: OrganizationRole;
  isUserTargetingAllowed?: boolean;
  /** False when the workspace has no contact directory, so it has no contacts to target (decision 13). */
  hasContactDirectory: boolean;
  /**
   * The survey's segment when it is from another contact directory than the workspace's, or the workspace
   * has none: its filters reach nobody until new targeting is chosen (decision 4).
   */
  otherDirectorySegmentId?: string | null;
  isSpamProtectionAllowed: boolean;
  workspacePermission: TTeamPermission | null;
  isQuotasAllowed: boolean;
  quotas: TSurveyQuota[];
  surveySchedulingConfig: TSurveySchedulingConfig;
  locale: TUserLocale;
  appSetupCompleted: boolean;
  /** A save or publish was blocked because the survey has no trigger (ENG-2581). */
  hasTriggerError?: boolean;
  /** Null when the organisation isn't entitled to data retention. */
  dataRetention?: TSurveyDataRetentionContext;
  /** The creatives that open this survey (the editor reads them once for every card). */
  linkedCreatives: TSurveyLinkedCreative[];
  /** The shared-segment edit open in the targeting card (ENG-6957). */
  sharedSegmentEdit: TSharedSegmentEdit | null;
  setSharedSegmentEdit: Dispatch<SetStateAction<TSharedSegmentEdit | null>>;
  /** Custom head scripts are self-hosted only. */
  isFormbricksCloud: boolean;
  /** The workspace's own head scripts, which a survey's add to or replace. */
  workspaceHeadScripts: string | null;
  /** Manage access, which changing a survey's head scripts takes. */
  canManageWorkspace: boolean;
}

export const SettingsView = ({
  localSurvey,
  setLocalSurvey,
  actionClasses,
  contactAttributeKeys,
  segments,
  responseCount,
  finishedResponseCount,
  membershipRole,
  isUserTargetingAllowed = false,
  hasContactDirectory,
  otherDirectorySegmentId = null,
  isSpamProtectionAllowed,
  isQuotasAllowed,
  workspacePermission,
  quotas,
  surveySchedulingConfig,
  locale,
  appSetupCompleted,
  hasTriggerError = false,
  dataRetention = null,
  linkedCreatives,
  sharedSegmentEdit,
  setSharedSegmentEdit,
  isFormbricksCloud,
  workspaceHeadScripts,
  canManageWorkspace,
}: Readonly<SettingsViewProps>) => {
  const isAppSurvey = localSurvey.type === "app";
  const historyRevision = useHistoryRevision();

  return (
    <div className="mt-12 space-y-3 p-5">
      <HowToSendCard
        localSurvey={localSurvey}
        setLocalSurvey={setLocalSurvey}
        appSetupCompleted={appSetupCompleted}
        popupsShowingSurvey={getPopupsShowingSurvey(linkedCreatives)}
      />

      {localSurvey.type === "app" ? (
        <div>
          {isUserTargetingAllowed && !hasContactDirectory && (
            <TargetingNoDirectoryCard
              membershipRole={membershipRole}
              targetsOtherDirectorySegment={
                localSurvey.segment?.id === otherDirectorySegmentId && localSurvey.segment.filters.length > 0
              }
            />
          )}
          {isUserTargetingAllowed && hasContactDirectory && (
            <div className="relative">
              <div className="blur-none">
                {/* Remounted on undo and redo too: the card holds the segment it mounted with, and a
                    restore can bring back other filters under the same segment id. */}
                <TargetingCard
                  key={`${localSurvey.segment?.id}-${historyRevision}`}
                  localSurvey={localSurvey}
                  setLocalSurvey={setLocalSurvey}
                  contactAttributeKeys={contactAttributeKeys}
                  segments={segments}
                  otherDirectorySegmentId={otherDirectorySegmentId}
                  initialSegment={segments.find((segment) => segment.id === localSurvey.segment?.id)}
                  sharedSegmentEdit={sharedSegmentEdit}
                  setSharedSegmentEdit={setSharedSegmentEdit}
                />
              </div>
            </div>
          )}
          {!isUserTargetingAllowed && <TargetingUpsellCard />}
        </div>
      ) : null}

      <WhenToSendCard
        localSurvey={localSurvey}
        setLocalSurvey={setLocalSurvey}
        workspaceId={localSurvey.workspaceId}
        propActionClasses={actionClasses}
        membershipRole={membershipRole}
        workspacePermission={workspacePermission}
        hasError={hasTriggerError}
        openedByCreatives={linkedCreatives}
      />
      {/* Quotas are never for sale online: On shows the card, otherwise there is none. */}
      {isQuotasAllowed && (
        <QuotasCard localSurvey={localSurvey} quotas={quotas} hasResponses={responseCount > 0} />
      )}

      <ResponseOptionsCard
        localSurvey={localSurvey}
        setLocalSurvey={setLocalSurvey}
        finishedResponseCount={finishedResponseCount}
        isSpamProtectionAllowed={isSpamProtectionAllowed}
        surveySchedulingConfig={surveySchedulingConfig}
        locale={locale}
      />

      <RecontactOptionsCard
        localSurvey={localSurvey}
        setLocalSurvey={setLocalSurvey}
        creativeOpenedMode={getCreativeOpenedMode({
          triggers: localSurvey.triggers,
          creatives: linkedCreatives,
        })}
      />

      {dataRetention ? (
        <SurveyRetentionCard
          surveyId={localSurvey.id}
          surveyName={localSurvey.name}
          context={dataRetention}
        />
      ) : null}

      {isAppSurvey && (
        <SurveyPlacementCard
          localSurvey={localSurvey}
          setLocalSurvey={setLocalSurvey}
          isShownByPopup={getPopupsShowingSurvey(linkedCreatives).length > 0}
        />
      )}

      {localSurvey.type === "link" && !isFormbricksCloud && (
        <CustomHeadScriptsCard
          localSurvey={localSurvey}
          setLocalSurvey={setLocalSurvey}
          workspaceHeadScripts={workspaceHeadScripts}
          canManage={canManageWorkspace}
        />
      )}
    </div>
  );
};
