export const SAMPLE_PAYLOAD = {
  event: "call.ended",
  customer: { id: "C-90211", tier: "gold" },
  handle_time_sec: 412,
  resolved: false,
  agent: null,
  tags: ["billing", "vip"],
};

export const webhookTrigger = {
  id: "trigger",
  type: "trigger",
  triggerType: "webhook",
  config: {},
} as const;

export const emailNode = (id: string, label?: string) => ({
  id,
  type: "action" as const,
  actionType: "send_email" as const,
  label,
  config: {
    to: "",
    from: "noreply@example.com",
    replyTo: [],
    subject: "",
    body: "",
    attachResponseData: false,
  },
});
