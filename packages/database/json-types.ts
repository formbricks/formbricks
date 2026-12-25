/* eslint-disable @typescript-eslint/no-namespace -- using namespaces is required for prisma-json-types-generator */
import { type TActionClassNoCodeConfig } from "@formbricks/types/action-classes";
import type {
  TChartConfig,
  TChartQuery,
  TDashboardWidgetContent,
  TWidgetLayout,
} from "@formbricks/types/analysis";
import type { TOrganizationAccess } from "@formbricks/types/api-key";
import { type TCalBookingsByQuestionId } from "@formbricks/types/cal-booking";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { type TEmbeddedDataDefaultValue } from "@formbricks/types/embedded-data";
import { type TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import { type TIntegrationConfig } from "@formbricks/types/integration";
import {
  type TOrganizationBilling,
  type TOrganizationBillingPlanLimits,
  type TOrganizationStripeBilling,
  type TOrganizationWhitelabel,
} from "@formbricks/types/organizations";
import type { TSurveyQuotaLogic } from "@formbricks/types/quota";
import {
  type TResponseContactAttributes,
  type TResponseData,
  type TResponseMeta,
  type TResponseTtc,
  type TResponseVariables,
} from "@formbricks/types/responses";
import { type TBaseFilters } from "@formbricks/types/segment";
import type { TShowConditionGroup } from "@formbricks/types/show-conditions";
import { type TSurveyBlock, type TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import type { TSurveyFollowUpAction, TSurveyFollowUpTrigger } from "@formbricks/types/surveys/follow-up";
import type { TResponseNotShown } from "@formbricks/types/surveys/not-shown";
import {
  type TSurveyClosedMessage,
  type TSurveyEnding,
  type TSurveyHiddenFields,
  type TSurveyInlineTriggers,
  type TSurveyMetadata,
  type TSurveyQuestions,
  type TSurveyRecaptcha,
  type TSurveySingleUse,
  type TSurveyStyling,
  type TSurveyVariables,
  type TSurveyWelcomeCard,
  type TSurveyWorkspaceOverwrites,
} from "@formbricks/types/surveys/types";
import type { TUserLocale, TUserNotificationSettings } from "@formbricks/types/user";
import { type TLogo, type TWorkspaceConfig, type TWorkspaceStyling } from "@formbricks/types/workspace";
import type {
  TWorkflowDefinition,
  TWorkflowExecutableDefinition,
  TWorkflowRunData,
  TWorkflowRunLogInput,
  TWorkflowRunLogOutput,
  TWorkflowSampleData,
  TWorkflowTriggerRunPayload,
} from "@formbricks/workflows";

declare global {
  namespace PrismaJson {
    export type ActionProperties = Record<string, string>;
    export type ActionClassNoCodeConfig = TActionClassNoCodeConfig;
    export type IntegrationConfig = TIntegrationConfig;
    export type WorkspaceConfig = TWorkspaceConfig;
    export type ResponseData = TResponseData;
    export type ResponseIngestFlags = TIngestFlag[];
    export type ResponseCalBookings = TCalBookingsByQuestionId;
    export type ResponseNotShown = TResponseNotShown;
    export type ResponseVariables = TResponseVariables;
    export type ResponseTtc = TResponseTtc;
    export type ResponseMeta = TResponseMeta;
    export type ResponseContactAttributes = TResponseContactAttributes;
    /** A survey invite's Embedded Data, keyed by field name (ADR 0095). */
    export type SurveyInviteEmbeddedData = Record<string, string | number | boolean>;
    export type SurveyWelcomeCard = TSurveyWelcomeCard;
    // eslint-disable-next-line typescript/no-deprecated -- the legacy `questions` JSON column still exists for the v1 API
    export type SurveyQuestions = TSurveyQuestions;
    export type SurveyBlocks = TSurveyBlock;
    export type SurveyEnding = TSurveyEnding;
    export type SurveyHiddenFields = TSurveyHiddenFields;
    export type SurveyVariables = TSurveyVariables;
    export type SurveyInlineTriggers = TSurveyInlineTriggers;
    export type SurveyWorkspaceOverwrites = TSurveyWorkspaceOverwrites;
    export type SurveyStyling = TSurveyStyling;
    export type SurveyClosedMessage = TSurveyClosedMessage;
    export type SurveySingleUse = TSurveySingleUse;
    export type SurveyRecaptcha = TSurveyRecaptcha;
    export type FinishLater = TFinishLater;
    export type SurveyShowConditions = TShowConditionGroup;
    export type SurveyStartLogic = TSurveyBlockLogic[];
    export type SurveyLinkMetadata = TSurveyMetadata;
    export type OrganizationBilling = TOrganizationBilling;
    export type OrganizationBillingPlanLimits = TOrganizationBillingPlanLimits;
    export type OrganizationStripeBilling = TOrganizationStripeBilling;
    export type OrganizationWhitelabel = TOrganizationWhitelabel;
    export type UserNotificationSettings = TUserNotificationSettings;
    export type SegmentFilter = TBaseFilters;
    export type Styling = TWorkspaceStyling;
    export type CustomCssStored = TCustomCssStored;
    export type Logo = TLogo;
    export type Locale = TUserLocale;
    export type SurveyFollowUpTrigger = TSurveyFollowUpTrigger;
    export type SurveyFollowUpAction = TSurveyFollowUpAction;
    export type OrganizationAccess = TOrganizationAccess;
    export type SurveyMetadata = TSurveyMetadata;
    export type SurveyQuotaLogic = TSurveyQuotaLogic;
    export type EmbeddedDataDefaultValue = TEmbeddedDataDefaultValue;
    export type ChartQuery = TChartQuery;
    export type ChartConfig = TChartConfig;
    export type WidgetLayout = TWidgetLayout;
    export type DashboardWidgetContent = TDashboardWidgetContent;
    export type WorkflowDefinition = TWorkflowDefinition;
    export type WorkflowExecutableDefinition = TWorkflowExecutableDefinition;
    export type WorkflowTriggerRunPayload = TWorkflowTriggerRunPayload;
    export type WorkflowRunData = TWorkflowRunData;
    export type WorkflowRunLogInput = TWorkflowRunLogInput;
    export type WorkflowRunLogOutput = TWorkflowRunLogOutput;
    export type WorkflowSampleData = TWorkflowSampleData;
  }
}
