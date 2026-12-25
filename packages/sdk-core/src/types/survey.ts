export type TActionClassPageUrlRule =
  | "exactMatch"
  | "contains"
  | "startsWith"
  | "endsWith"
  | "notMatch"
  | "notContains"
  | "matchesRegex";

export type TActionClassNoCodeConfig =
  | {
      type: "click";
      urlFilters: {
        value: string;
        rule: TActionClassPageUrlRule;
      }[];
      urlFiltersConnector?: "or" | "and";
      elementSelector: {
        cssSelector?: string;
        innerHtml?: string;
      };
    }
  | {
      type: "pageView";
      urlFilters: {
        value: string;
        rule: TActionClassPageUrlRule;
      }[];
      urlFiltersConnector?: "or" | "and";
    }
  | {
      type: "exitIntent";
      urlFilters: {
        value: string;
        rule: TActionClassPageUrlRule;
      }[];
      urlFiltersConnector?: "or" | "and";
    }
  | {
      type: "fiftyPercentScroll";
      urlFilters: {
        value: string;
        rule: TActionClassPageUrlRule;
      }[];
      urlFiltersConnector?: "or" | "and";
    }
  | {
      type: "pageDwell";
      urlFilters: {
        value: string;
        rule: TActionClassPageUrlRule;
      }[];
      urlFiltersConnector?: "or" | "and";
      timeInSeconds: number;
    };

export interface TTrackProperties {
  hiddenFields: Record<string, string | number | string[]>;
}

/** A survey with an unfinished response in this browser: it can show again, or was closed in this visit. */
export type TUnfinishedState = "unfinished" | "closed";
