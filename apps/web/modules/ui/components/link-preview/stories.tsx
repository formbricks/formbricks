import { Meta, StoryObj } from "@storybook/react-vite";
import { LinkPreview } from "./index";

const meta: Meta<typeof LinkPreview> = {
  title: "UI/LinkPreview",
  component: LinkPreview,
  tags: ["autodocs"],
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "The **LinkPreview** shows how a shared survey link looks: the card a chat app unfurls (image at 1200 × 630, domain, title, one line of description) and, under it, the browser tab with favicon and title. Empty share card fields fall back to the survey's title and description; with no image it shows the generated card in the brand color. Light only, not interactive.",
      },
    },
  },
};

export default meta;
type Story = StoryObj<typeof LinkPreview>;

const fallback = { title: "Customer survey", description: "Tell us how we did." };

export const ShareCard: Story = {
  args: {
    shareCard: { title: "Win a voucher", description: "Two minutes, five questions." },
    fallback,
    brandColor: "#0f766e",
    domain: "surveys.example.com",
    faviconUrl: null,
  },
};

export const EmptyShareCard: Story = {
  args: { shareCard: {}, fallback, brandColor: "#0f766e", domain: "surveys.example.com", faviconUrl: null },
};
