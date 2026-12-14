import type { TSurveyQuota, TSurveyQuotaAction, TSurveyQuotaInput } from "@formbricks/types/quota";

/** Fields shared by the quota API and editor. Keep database-only fields out of copies. */
export const getQuotaInput = (quota: TSurveyQuotaInput): TSurveyQuotaInput => ({
  surveyId: quota.surveyId,
  name: quota.name,
  limit: quota.limit,
  logic: quota.logic,
  action: quota.action,
  endingCardId: quota.endingCardId,
  countPartialSubmissions: quota.countPartialSubmissions,
});

type QuotaFull =
  | {
      quotaFull: true;
      quota: {
        id: string;
        action: TSurveyQuotaAction;
        endingCardId?: string;
      };
    }
  | {
      quotaFull: false;
    };

export const createQuotaFullObject = (quota?: TSurveyQuota): QuotaFull => {
  if (!quota) return { quotaFull: false };

  return {
    quotaFull: true,
    quota: {
      id: quota.id,
      action: quota.action,
      ...(quota.endingCardId ? { endingCardId: quota.endingCardId } : {}),
    },
  };
};
