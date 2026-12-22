import { type Page } from "@playwright/test";
import { filterChips } from "../utils/dashboards";

// A locked chip says so in screen-reader text: "<filter>, locked".
export const lockedChip = (page: Page, name: RegExp) => filterChips(page).getByText(name);
