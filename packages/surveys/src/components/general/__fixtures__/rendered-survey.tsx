import { type RenderResult, render, within } from "@testing-library/preact";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { RenderSurvey } from "@/components/general/render-survey";

/**
 * Renders the REAL survey tree — container, card stack, block, element and survey-ui control — in
 * happy-dom, for the attribute and structure contracts that used to cost a Playwright browser and a
 * seeded tenant. Only what happy-dom cannot judge (real focus order, layout, painting) stays in
 * `apps/web/playwright`.
 *
 * `react-i18next` is mocked to return the key (`vitestSetup.ts`), so every translated string below is
 * its locale key: the Next button is named `common.next`.
 */

export const i18n = (value: string) => ({ default: value });

type TBlock = TJsWorkspaceStateSurvey["blocks"][number];
type TElement = TBlock["elements"][number];

export const ENDING_ID = "ending-1";
export const ENDING_HEADLINE = "Thanks for your feedback!";

/** One block per element, in order, unless `blocks` is given explicitly. */
export const buildSurvey = ({
  elements = [],
  blocks,
  ...overrides
}: {
  elements?: Record<string, unknown>[];
  blocks?: Record<string, unknown>[][];
} & Partial<Record<keyof TJsWorkspaceStateSurvey, unknown>> = {}): TJsWorkspaceStateSurvey => {
  const groups = blocks ?? elements.map((element) => [element]);
  return {
    id: "survey12345678901234567890",
    name: "Rendered survey",
    type: "link",
    status: "inProgress",
    questions: [],
    blocks: groups.map((group, index) => ({
      id: `block-${index.toString()}`,
      name: `Block ${index.toString()}`,
      elements: group as unknown as TElement[],
      logic: [],
    })) as unknown as TBlock[],
    endings: [{ id: ENDING_ID, type: "endScreen", headline: i18n(ENDING_HEADLINE) }],
    welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
    variables: [],
    styling: {},
    languages: [],
    hiddenFields: { enabled: false, fieldIds: [] },
    triggers: [],
    segment: null,
    recontactDays: null,
    displayLimit: null,
    displayPercentage: null,
    displayOption: "displayOnce",
    autoClose: null,
    delay: 0,
    showLanguageSwitch: false,
    isBackButtonHidden: false,
    isAutoProgressingEnabled: false,
    recaptcha: { enabled: false },
    workspaceOverwrites: null,
    ...overrides,
  } as unknown as TJsWorkspaceStateSurvey;
};

/** Renders the survey through the same `RenderSurvey` entry the bundle mounts. */
export const renderSurvey = (
  survey: TJsWorkspaceStateSurvey,
  props: Partial<SurveyContainerProps> = {}
): RenderResult =>
  render(
    <RenderSurvey
      survey={survey}
      styling={{}}
      isBrandingEnabled={false}
      languageCode="default"
      mode="inline"
      isPreviewMode
      {...props}
    />
  );

/**
 * The current card's nav button. The stacked layout keeps peeking cards mounted, each with its own
 * dummy copy of the buttons at `tabindex="-1"`; only the current card's button is focusable.
 */
export const navButton = (name: string, root: HTMLElement = document.body): HTMLElement => {
  const live = within(root)
    .getAllByRole("button", { name })
    .filter((button) => button.getAttribute("tabindex") !== "-1");
  if (live.length !== 1) {
    throw new Error(`expected one focusable "${name}" button, found ${live.length.toString()}`);
  }
  return live[0];
};

/** Resolves an element by id, without CSS escaping: ids here are generated and can start with a digit. */
export const byId = (id: string): HTMLElement | null => document.getElementById(id);

/** Every node that lists `id` among its aria-describedby IDREFs. */
export const describedBy = (id: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>("[aria-describedby]")).filter((node) =>
    (node.getAttribute("aria-describedby") ?? "").split(/\s+/).includes(id)
  );

/**
 * Resolves a control's aria-describedby IDREF list against the document. Asserting the attribute
 * alone would pass against a dangling reference — an id that points at nothing announces nothing.
 */
export const resolveDescription = (control: Element) => {
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return ids.map((id) => {
    const target = document.getElementById(id);
    return {
      id,
      exists: target !== null,
      text: target?.textContent?.trim() ?? null,
      ariaLive: target?.getAttribute("aria-live") ?? null,
    };
  });
};

export { screen } from "@testing-library/preact";
