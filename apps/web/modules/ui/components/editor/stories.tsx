import { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Editor } from "./index";

const FOOTER_TEXT =
  '<p>You get this email because you took part in our survey. <a href="https://example.com/privacy">Privacy policy</a></p>';

const meta: Meta<typeof Editor> = {
  title: "UI/Editor",
  component: Editor,
  tags: ["autodocs"],
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "The **Editor** is the shared rich-text field (Lexical). With `characterLimit`, a gray bar under the text shows the visible-text count and the limit; links and formatting don't count. Over the limit the count turns red and a polite live region says the limit. `onCharacterCountChange` hands the count to the caller, which decides what an over-limit text blocks (e.g. saving).",
      },
    },
  },
  argTypes: {
    characterLimit: {
      control: "number",
      description: "Most characters of visible text; shows the counter bar when set",
      table: { category: "Behavior" },
    },
    editable: {
      control: "boolean",
      table: { category: "Behavior" },
    },
    excludedToolbarItems: {
      control: "object",
      table: { category: "Appearance" },
    },
  },
  args: {
    getText: () => FOOTER_TEXT,
    setText: fn(),
    onCharacterCountChange: fn(),
    excludedToolbarItems: ["blockType", "underline"],
    disableLists: true,
    isExternalUrlsAllowed: true,
  },
} satisfies Meta<typeof Editor>;

export default meta;

type Story = StoryObj<typeof meta>;

/** No limit: the editor as it has always looked, without the counter bar. */
export const Default: Story = {};

/** Under the limit: the count is gray. The link's address doesn't count, only "Privacy policy". */
export const WithCharacterLimit: Story = {
  args: {
    characterLimit: 2000,
  },
};

/** Over the limit: the count turns red and screen readers hear the limit. */
export const OverCharacterLimit: Story = {
  args: {
    characterLimit: 40,
  },
};
