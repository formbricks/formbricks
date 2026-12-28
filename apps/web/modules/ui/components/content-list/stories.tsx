import { Meta, StoryObj } from "@storybook/react-vite";
import { ClipboardListIcon, HeadingIcon, ImageIcon, MousePointerClickIcon, TypeIcon } from "lucide-react";
import { useState } from "react";
import { userEvent, within } from "storybook/test";
import { getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import {
  ContentList,
  ContentListSetting,
  type TContentListItemType,
  type TContentListSection,
} from "./index";

type TDemoItem =
  | { id: string; type: "image"; alt: string }
  | { id: string; type: "headline"; text: string }
  | { id: string; type: "text"; text: string }
  | { id: string; type: "survey"; surveyName: string }
  | { id: string; type: "button"; label: string };

type TDemoSection = TContentListSection<TDemoItem> & { background: "none" | "color" | "photo" };

let nextId = 0;
const demoId = () => `demo-${++nextId}`;

const DEFAULT_SECTIONS: TDemoSection[] = [
  {
    id: "section-header",
    background: "photo",
    items: [
      { id: "item-logo", type: "image", alt: "CareCompass" },
      { id: "item-headline", type: "headline", text: "Open Enrollment is Oct. 15 – Dec. 7" },
      { id: "item-text", type: "text", text: "Get important updates, straight to your inbox" },
    ],
  },
  {
    id: "section-survey",
    background: "color",
    items: [{ id: "item-survey", type: "survey", surveyName: "Open Enrollment sign-up" }],
  },
];

const BACKGROUND_LABELS = { none: "No background", color: "Color background", photo: "Photo background" };

const getItemTypes = (sections: readonly TDemoSection[]): TContentListItemType<TDemoItem>[] => {
  const hasSurvey = sections.some((section) => section.items.some((item) => item.type === "survey"));
  const hasButton = sections.some((section) => section.items.some((item) => item.type === "button"));
  return [
    {
      type: "image",
      icon: ImageIcon,
      label: "Image",
      help: "A picture, or the brand kit's logo",
      create: () => ({ id: demoId(), type: "image", alt: "" }),
    },
    {
      type: "headline",
      icon: HeadingIcon,
      label: "Headline",
      help: "One line of large text",
      create: () => ({ id: demoId(), type: "headline", text: "" }),
    },
    {
      type: "text",
      icon: TypeIcon,
      label: "Text",
      help: "A paragraph with bold, italic and links",
      create: () => ({ id: demoId(), type: "text", text: "" }),
    },
    {
      type: "survey",
      icon: ClipboardListIcon,
      label: "Survey",
      help: "Your survey's first question, in place",
      once: true,
      disabledReason: hasButton ? "A Pop-up holds a survey or a button, not both." : undefined,
      create: () => ({ id: demoId(), type: "survey", surveyName: "" }),
    },
    {
      type: "button",
      icon: MousePointerClickIcon,
      label: "Button",
      help: "Opens a link or a survey",
      once: true,
      disabledReason: hasSurvey ? "A Pop-up holds a survey or a button, not both." : undefined,
      create: () => ({ id: demoId(), type: "button", label: "" }),
    },
  ];
};

const getItemText = (item: TDemoItem): string => {
  switch (item.type) {
    case "image":
      return item.alt;
    case "headline":
    case "text":
      return item.text;
    case "survey":
      return item.surveyName;
    case "button":
      return item.label;
  }
  throw new Error("Unhandled demo item", { cause: item satisfies never });
};

const withItemText = (item: TDemoItem, value: string): TDemoItem => {
  switch (item.type) {
    case "image":
      return { ...item, alt: value };
    case "headline":
    case "text":
      return { ...item, text: value };
    case "survey":
      return { ...item, surveyName: value };
    case "button":
      return { ...item, label: value };
  }
  throw new Error("Unhandled demo item", { cause: item satisfies never });
};

const withSectionItemText = (section: TDemoSection, itemId: string, value: string): TDemoSection => ({
  ...section,
  items: section.items.map((item) => (item.id === itemId ? withItemText(item, value) : item)),
});

/** Headlines, Texts and Buttons need their text; the story marks the empty ones as errors. */
const getErrorIds = (sections: readonly TDemoSection[]) =>
  sections.flatMap((section) =>
    section.items
      .filter((item) => item.type !== "image" && getItemText(item).trim() === "")
      .map((item) => item.id)
  );

interface StoryArgs {
  initialSections: TDemoSection[];
  defaultOpenIds: string[];
  maxSections: number;
  maxItemsPerSection: number;
  withSectionSettings: boolean;
}

const DemoContentList = ({
  initialSections,
  defaultOpenIds,
  maxSections,
  maxItemsPerSection,
  withSectionSettings,
}: Readonly<StoryArgs>) => {
  const [sections, setSections] = useState<TDemoSection[]>(initialSections);
  const errorIds = getErrorIds(sections);

  const updateItem = (itemId: string, value: string) =>
    setSections((current) => current.map((section) => withSectionItemText(section, itemId, value)));

  const updateSection = (sectionId: string, background: TDemoSection["background"]) =>
    setSections((current) =>
      current.map((section) => (section.id === sectionId ? { ...section, background } : section))
    );

  return (
    <div className="max-w-xl">
      <ContentList
        sections={sections}
        onChange={setSections}
        itemTypes={getItemTypes(sections)}
        createSection={(): TDemoSection => ({ id: demoId(), background: "none", items: [] })}
        createId={demoId}
        errorIds={errorIds}
        limits={{ maxSections, maxItemsPerSection }}
        defaultOpenIds={defaultOpenIds}
        getItemSummary={(item) => getItemText(item) || "Not set yet"}
        getSectionSummary={(section) => BACKGROUND_LABELS[section.background]}
        renderSectionSettings={
          withSectionSettings
            ? (section) => (
                <ContentListSetting
                  label="Background"
                  labelId={`background-${section.id}-toggle-label`}
                  help="None, a colour, or a photo that fills the section.">
                  <TabToggle
                    id={`background-${section.id}`}
                    value={section.background}
                    onChange={(background) => updateSection(section.id, background)}
                    options={[
                      { value: "none", label: "None" },
                      { value: "color", label: "Color" },
                      { value: "photo", label: "Photo" },
                    ]}
                  />
                </ContentListSetting>
              )
            : undefined
        }
        renderItemSettings={(item, { hasError }) => {
          const fieldId = `field-${item.id}`;
          const error = hasError ? "Enter a text." : null;
          return (
            <ContentListSetting
              label={item.type === "image" ? "Text alternative" : "Text"}
              help={item.type === "image" ? "Read out by screen readers." : undefined}
              htmlFor={fieldId}
              error={error}>
              <Input
                id={fieldId}
                className="w-56"
                value={getItemText(item)}
                isInvalid={hasError}
                onChange={(event) => updateItem(item.id, event.target.value)}
                {...getFieldErrorAria(`${fieldId}-error`, error)}
              />
            </ContentListSetting>
          );
        }}
      />
    </div>
  );
};

const meta: Meta<StoryArgs> = {
  title: "UI/ContentList",
  tags: ["autodocs"],
  parameters: {
    layout: "padded",
    controls: { exclude: ["initialSections", "defaultOpenIds"] },
    docs: {
      description: {
        component:
          "The **ContentList** stacks content in one framed list: Section rows, and item rows indented under the Section they belong to. A row opens in place to show its settings (name and hint on the left, the control on the right, via `ContentListSetting`), and several rows can be open. The row menu moves (also across Sections at a Section's edge), duplicates and deletes; the grip drags items within and between Sections, empty ones too, and drags Sections with their items. Each Section ends with its own Add content, whose menu lists the caller's item types; a type that cannot be added now is shown disabled with the reason. The list is controlled and generic: the caller owns the data, the item types, the settings and which rows have an error. Drag and keyboard reordering are checked by hand here.",
      },
    },
  },
  argTypes: {
    withSectionSettings: {
      control: "boolean",
      description: "Section rows open to show the caller's Section settings",
      table: { category: "Behavior", type: { summary: "boolean" } },
    },
    maxSections: {
      control: { type: "number", min: 1, max: 10 },
      description: "Add section and Duplicate stop at this many Sections",
      table: { category: "Behavior", type: { summary: "number" } },
    },
    maxItemsPerSection: {
      control: { type: "number", min: 1, max: 10 },
      description: "Add content, Duplicate and drops stop when a Section holds this many items",
      table: { category: "Behavior", type: { summary: "number" } },
    },
    initialSections: { table: { category: "Content" } },
    defaultOpenIds: { table: { category: "Appearance" } },
  },
  args: {
    initialSections: DEFAULT_SECTIONS,
    defaultOpenIds: [],
    maxSections: 10,
    maxItemsPerSection: 10,
    withSectionSettings: true,
  },
  render: (args) => <DemoContentList key={JSON.stringify(args)} {...args} />,
};

export default meta;

type Story = StoryObj<StoryArgs>;

export const Default: Story = {};

export const AllOpen: Story = {
  args: {
    defaultOpenIds: [
      "section-header",
      "item-logo",
      "item-headline",
      "item-text",
      "section-survey",
      "item-survey",
    ],
  },
};

export const EmptySection: Story = {
  args: {
    initialSections: [
      DEFAULT_SECTIONS[0],
      { id: "section-empty", background: "none", items: [] },
      DEFAULT_SECTIONS[1],
    ],
  },
};

export const WithError: Story = {
  parameters: {
    docs: {
      description: {
        story: "The Headline has no text: its row shows the red dot and, open, the field is marked.",
      },
    },
  },
  args: {
    initialSections: [
      {
        ...DEFAULT_SECTIONS[0],
        items: [
          { id: "item-logo", type: "image", alt: "CareCompass" },
          { id: "item-headline", type: "headline", text: "" },
        ],
      },
      DEFAULT_SECTIONS[1],
    ],
    defaultOpenIds: ["item-headline"],
  },
};

export const DisabledType: Story = {
  parameters: {
    docs: {
      description: {
        story:
          "Add content of the last Section is open: Survey is already in the list and can exist only once, and Button cannot sit beside a survey, so both are disabled with the reason under their name. The Survey row has no Duplicate.",
      },
    },
  },
  play: async ({ canvasElement }) => {
    const addButtons = within(canvasElement).getAllByRole("button", { name: /add content/i });
    await userEvent.click(addButtons.at(-1)!);
  },
};
