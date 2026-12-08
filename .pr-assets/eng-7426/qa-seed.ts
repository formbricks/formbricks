/**
 * ENG-7426 local QA seed: two published, bilingual (English default, German) surveys for testing option
 * text unlocks and earlier texts (ADR 0069). QA-only: not part of the change, delete before merge.
 *
 *   A "ENG-7426 QA · Rename me"       no earlier texts yet. You rename options in the editor.
 *   B "ENG-7426 QA · Already renamed" earlier texts already stored, plus the tricky cases: an answer
 *                                     matching no option, and "Gift" (German for poison) as one
 *                                     option's English text and another's German text.
 *
 * Every response carries a hidden field `qa` (A1…A6, B1…B6), so the checklist can name responses.
 * Re-running deletes both surveys and their responses and seeds them again.
 *
 * Run from the repo root, after `pnpm db:seed` (or with --workspace <id>):
 *   pnpm --filter @formbricks/database exec dotenv -e ../../.env -- tsx ../../.pr-assets/eng-7426/qa-seed.ts
 */
import { PrismaClient } from "../../packages/database/src/prisma";
import { createPrismaPgAdapter } from "../../packages/database/src/prisma-adapter";

const SEED_WORKSPACE_ID = "clseedworkspace000000000";
const SEED_ADMIN_EMAIL = "admin@formbricks.com";
const SURVEY_A = "clqaeng7426renameme00001";
const SURVEY_B = "clqaeng7426renamed000001";

const prisma = new PrismaClient({ adapter: createPrismaPgAdapter().adapter });

type TLabel = { default: string; de: string };
type TOption = { id: string; code: string; label: TLabel; earlierLabels?: Record<string, string[]> };
type TAnswer = string | string[] | Record<string, string>;
type TResponse = { qa: string; language: "de" | null; data: Record<string, TAnswer> };

const t = (en: string, de: string): TLabel => ({ default: en, de });
const option = (id: string, code: string, label: TLabel, earlier?: Record<string, string[]>): TOption => ({
  id,
  code,
  label,
  ...(earlier ? { earlierLabels: earlier } : {}),
});

const single = (id: string, code: string, headline: TLabel, choices: TOption[]) => ({
  id,
  code,
  type: "multipleChoiceSingle",
  headline,
  required: false,
  shuffleOption: "none",
  choices,
});
const multi = (id: string, code: string, headline: TLabel, choices: TOption[]) => ({
  ...single(id, code, headline, choices),
  type: "multipleChoiceMulti",
});
const ranking = (id: string, code: string, headline: TLabel, choices: TOption[]) => ({
  ...single(id, code, headline, choices),
  type: "ranking",
});
const matrix = (id: string, code: string, headline: TLabel, rows: TOption[], columns: TOption[]) => ({
  id,
  code,
  type: "matrix",
  headline,
  required: false,
  shuffleOption: "none",
  rows,
  columns,
});

// ---------- Survey A: rename in the editor ----------

const appleA = option("apple", "1", t("Apple", "Apfel"));
const bananaA = option("banana", "2", t("Banana", "Banane"));
const cherryA = option("cherry", "3", t("Cherry", "Kirsche"));

const SURVEY_A_ELEMENTS = [
  single("fruit", "q1", t("Favourite fruit?", "Lieblingsobst?"), [appleA, bananaA, cherryA]),
  multi("fruits", "q2", t("Which fruits do you buy?", "Welches Obst kaufst du?"), [
    appleA,
    bananaA,
    cherryA,
    option("other", "4", t("Other", "Andere")),
  ]),
  ranking("rank", "q3", t("Rank these fruits", "Ordne dieses Obst"), [appleA, bananaA, cherryA]),
  matrix(
    "grid",
    "q4",
    t("How do you rate us?", "Wie bewertest du uns?"),
    [option("price", "1", t("Price", "Preis")), option("speed", "2", t("Speed", "Tempo"))],
    [option("good", "1", t("Good", "Gut")), option("bad", "2", t("Bad", "Schlecht"))]
  ),
];

const SURVEY_A_RESPONSES: TResponse[] = [
  {
    qa: "A1",
    language: null,
    data: {
      fruit: "Apple",
      fruits: ["Apple", "Banana"],
      rank: ["Apple", "Banana", "Cherry"],
      grid: { Price: "Good", Speed: "Bad" },
    },
  },
  {
    qa: "A2",
    language: null,
    data: {
      fruit: "Apple",
      fruits: ["Apple", "Kiwi"],
      rank: ["Banana", "Apple", "Cherry"],
      grid: { Price: "Good", Speed: "Good" },
    },
  },
  {
    qa: "A3",
    language: null,
    data: {
      fruit: "Banana",
      fruits: ["Banana"],
      rank: ["Cherry", "Banana", "Apple"],
      grid: { Price: "Bad", Speed: "Good" },
    },
  },
  {
    qa: "A4",
    language: "de",
    data: {
      fruit: "Apfel",
      fruits: ["Apfel", "Kirsche"],
      rank: ["Apfel", "Kirsche", "Banane"],
      grid: { Preis: "Gut", Tempo: "Schlecht" },
    },
  },
  {
    qa: "A5",
    language: "de",
    data: {
      fruit: "Kirsche",
      fruits: ["Banane", "Mango"],
      rank: ["Banane", "Apfel", "Kirsche"],
      grid: { Preis: "Schlecht", Tempo: "Gut" },
    },
  },
  {
    qa: "A6",
    language: null,
    data: { fruit: "Cherry", fruits: ["Cherry"], rank: ["Apple", "Cherry", "Banana"], grid: { Price: "Good" } },
  },
];

// ---------- Survey B: already renamed, the readers ----------

// As if an editor renamed Apple to "Green apple" and Apfel to "Grüner Apfel" after launch.
const appleB = option("apple", "1", t("Green apple", "Grüner Apfel"), { default: ["Apple"], de: ["Apfel"] });
const bananaB = option("banana", "2", t("Banana", "Banane"));
const cherryB = option("cherry", "3", t("Cherry", "Kirsche"));
// "Gift" is the English text of one option and the German text of the other.
const giftOptions = [option("gift", "1", t("Gift", "Geschenk")), option("poison", "2", t("Poison", "Gift"))];

const SURVEY_B_ELEMENTS = [
  single("fruit", "q1", t("Favourite fruit?", "Lieblingsobst?"), [appleB, bananaB]),
  single("present", "q2", t("What did you get?", "Was hast du bekommen?"), giftOptions),
  multi("fruits", "q3", t("Which fruits do you buy?", "Welches Obst kaufst du?"), [
    appleB,
    bananaB,
    option("other", "3", t("Other", "Andere")),
  ]),
  ranking("rank", "q4", t("Rank these fruits", "Ordne dieses Obst"), [appleB, bananaB, cherryB]),
  matrix(
    "grid",
    "q5",
    t("How do you rate these?", "Wie bewertest du diese?"),
    [...giftOptions, option("price", "3", t("Price", "Preis"), { default: ["Cost"] })],
    [option("good", "1", t("Good", "Gut"), { default: ["OK"] }), option("bad", "2", t("Bad", "Schlecht"))]
  ),
];

const SURVEY_B_RESPONSES: TResponse[] = [
  {
    qa: "B1",
    language: null,
    data: {
      fruit: "Apple",
      present: "Gift",
      fruits: ["Apple", "Kiwi"],
      rank: ["Apple", "Banana", "Cherry"],
      grid: { Gift: "Good", Cost: "OK" },
    },
  },
  {
    qa: "B2",
    language: "de",
    data: {
      fruit: "Apfel",
      present: "Gift",
      fruits: ["Apfel"],
      rank: ["Banane", "Apfel", "Kirsche"],
      grid: { Gift: "Gut", Preis: "Schlecht" },
    },
  },
  {
    qa: "B3",
    language: null,
    data: {
      fruit: "Green apple",
      present: "Poison",
      fruits: ["Green apple", "Banana"],
      rank: ["Banana", "Cherry", "Green apple"],
      grid: { Poison: "Bad", Price: "Good" },
    },
  },
  {
    qa: "B4",
    language: "de",
    data: {
      fruit: "Grüner Apfel",
      present: "Geschenk",
      fruits: ["Banane"],
      rank: ["Kirsche", "Banane", "Grüner Apfel"],
      grid: { Geschenk: "Gut" },
    },
  },
  {
    qa: "B5",
    language: null,
    data: { fruit: "Mango", present: "Gift", fruits: ["Durian"], grid: { Gift: "Meh" } },
  },
  {
    qa: "B6",
    language: null,
    data: {
      fruit: "Banana",
      present: "Poison",
      fruits: ["Banana"],
      rank: ["Cherry", "Banana", "Apple"],
      grid: { Mystery: "Good" },
    },
  },
];

// ---------- seeding ----------

const findWorkspaceId = async (): Promise<string> => {
  const flag = process.argv.indexOf("--workspace");
  if (flag !== -1 && process.argv[flag + 1]) return process.argv[flag + 1];
  const seeded = await prisma.workspace.findUnique({ where: { id: SEED_WORKSPACE_ID }, select: { id: true } });
  if (seeded) return seeded.id;
  const admin = await prisma.user.findUnique({
    where: { email: SEED_ADMIN_EMAIL },
    select: { memberships: { select: { organizationId: true }, take: 1 } },
  });
  const workspace = await prisma.workspace.findFirst({
    where: admin?.memberships[0] ? { organizationId: admin.memberships[0].organizationId } : {},
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!workspace) throw new Error("No workspace found: run `pnpm db:seed` first, or pass --workspace <id>.");
  return workspace.id;
};

const seedSurvey = async (
  workspaceId: string,
  languageIds: { en: string; de: string },
  id: string,
  name: string,
  elements: unknown[],
  responses: TResponse[]
): Promise<void> => {
  await prisma.survey.deleteMany({ where: { id } });
  await prisma.survey.create({
    data: {
      id,
      name,
      workspaceId,
      type: "link",
      status: "inProgress",
      blocks: [{ id: `${id.slice(0, 20)}blk1`, name: "Block 1", elements }] as never,
      hiddenFields: { enabled: true, fieldIds: ["qa"] },
      showLanguageSwitch: true,
      languages: {
        create: [
          { languageId: languageIds.en, default: true, enabled: true },
          { languageId: languageIds.de, default: false, enabled: true },
        ],
      },
    },
  });
  for (const response of responses) {
    const display = await prisma.display.create({ data: { surveyId: id } });
    await prisma.response.create({
      data: {
        surveyId: id,
        displayId: display.id,
        finished: true,
        language: response.language,
        data: { ...response.data, qa: response.qa },
      },
    });
  }
};

const main = async (): Promise<void> => {
  const workspaceId = await findWorkspaceId();
  const language = (code: string) =>
    prisma.language.upsert({
      where: { workspaceId_code: { workspaceId, code } },
      update: {},
      create: { workspaceId, code },
      select: { id: true },
    });
  const languageIds = { en: (await language("en")).id, de: (await language("de")).id };

  await seedSurvey(
    workspaceId,
    languageIds,
    SURVEY_A,
    "ENG-7426 QA · Rename me",
    SURVEY_A_ELEMENTS,
    SURVEY_A_RESPONSES
  );
  await seedSurvey(
    workspaceId,
    languageIds,
    SURVEY_B,
    "ENG-7426 QA · Already renamed",
    SURVEY_B_ELEMENTS,
    SURVEY_B_RESPONSES
  );

  const base = `${process.env.WEBAPP_URL ?? "http://localhost:3000"}/workspaces/${workspaceId}/surveys`;
  console.log(`Seeded in workspace ${workspaceId}:`);
  console.log(`  A  Rename me        ${base}/${SURVEY_A}/summary   (editor: ${base}/${SURVEY_A}/edit)`);
  console.log(`  B  Already renamed  ${base}/${SURVEY_B}/summary`);
};

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
