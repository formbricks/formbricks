import { z } from "zod";

export const WORKFLOW_ACTIONS = {
  SEND_EMAIL: "send_email",
  HTTP_REQUEST: "http_request",
  CREATE_INVITE: "create_invite",
} as const;

export const ZWorkflowActionType = z.enum(Object.values(WORKFLOW_ACTIONS));
export type TWorkflowActionType = z.infer<typeof ZWorkflowActionType>;
