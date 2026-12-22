import { type Page } from "@playwright/test";
import { filterChips } from "../utils/dashboards";

// ENG-6896 user stories, "Dashboard filters": anyone who can open a dashboard filters it for themselves in
// the table toolbar (Filter → Advanced filter, chips); those filters live in the page URL and a cookie, never
// on the dashboard. An Owner or Manager can lock the filters they set for everyone: they are saved on the
// dashboard with their values, the server applies them to every chart read, and a Dashboard viewer sees them
// as locked chips it cannot remove.

// A locked chip says so in screen-reader text: "<filter>, locked".
export const lockedChip = (page: Page, name: RegExp) => filterChips(page).getByText(name);
