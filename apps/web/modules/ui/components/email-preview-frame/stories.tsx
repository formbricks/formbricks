import { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { EmailPreviewFrame } from "./index";

// Stands in for the server render: in the app the HTML always comes from the email the server sends.
const SAMPLE_EMAIL_HTML = `<table width="100%" bgcolor="#f1f5f9" cellpadding="0" cellspacing="0" role="presentation">
  <tr>
    <td align="center" style="padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
      <table width="480" bgcolor="#ffffff" cellpadding="0" cellspacing="0" role="presentation" style="border-radius:8px">
        <tr>
          <td style="padding:32px;color:#0f172a;font-size:15px;line-height:24px">
            <p style="margin:0 0 16px">Hi there,</p>
            <p style="margin:0 0 24px">We'd love to hear how your visit went. It takes about two minutes.</p>
            <a href="https://example.com" style="display:inline-block;background:#00c4b8;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none">Start the survey</a>
          </td>
        </tr>
      </table>
      <p style="margin:24px 0 0;color:#475569;font-size:12px">This email was sent via Formbricks</p>
    </td>
  </tr>
</table>`;

const meta: Meta<typeof EmailPreviewFrame> = {
  title: "UI/EmailPreviewFrame",
  component: EmailPreviewFrame,
  tags: ["autodocs"],
  parameters: {
    layout: "padded",
    controls: { sort: "alpha", exclude: ["onRetry"] },
    docs: {
      description: {
        component:
          "The **EmailPreviewFrame** shows an email as the server renders it for sending, inside a mail-client frame with window dots, a To row and a Subject row. The email sits in one titled, sandboxed frame that grows to its height, is skipped by Tab and has nothing interactive inside. While the email renders it shows the spinner; a failed render shows the error alert with retry.",
      },
    },
  },
  argTypes: {
    loading: {
      control: "boolean",
      description: "Shows the spinner instead of the email",
      table: { category: "Behavior", type: { summary: "boolean" }, defaultValue: { summary: "false" } },
      order: 1,
    },
    error: {
      control: "text",
      description: "Message of a failed render, shown in an error alert instead of the email",
      table: { category: "Behavior", type: { summary: "string" } },
      order: 2,
    },
    to: {
      control: "text",
      description: "Address shown in the To row",
      table: { category: "Content", type: { summary: "string" } },
      order: 3,
    },
    subject: {
      control: "text",
      description: "Text shown in the Subject row",
      table: { category: "Content", type: { summary: "string" } },
      order: 4,
    },
    html: {
      control: "text",
      description: "The server-rendered email HTML; empty shows the spinner",
      table: { category: "Content", type: { summary: "string" } },
      order: 5,
    },
  },
  args: {
    to: "respondent@example.com",
    subject: "How was your visit?",
    html: SAMPLE_EMAIL_HTML,
    onRetry: fn(),
  },
};

export default meta;
type Story = StoryObj<typeof EmailPreviewFrame>;

export const Default: Story = {};

export const Loading: Story = {
  args: { loading: true },
};

export const RenderFailed: Story = {
  args: { error: "Something went wrong. Please try again." },
};

export const RenderFailedWithoutRetry: Story = {
  args: { error: "Something went wrong. Please try again.", onRetry: undefined },
};
