# ENG-7426 local QA checklist

QA-only, like `qa-seed.ts` next to it. Delete both before merge.

## Setup (once)

From the repo root, on the PR branch:

```bash
git fetch origin claude/vigilant-gauss-pyzxxm && git checkout claude/vigilant-gauss-pyzxxm && git pull
```

```bash
pnpm install
```

```bash
pnpm db:up && pnpm db:migrate:dev
```

```bash
SEED_API_KEY=qa7426localtestkey pnpm db:seed
```

```bash
pnpm --filter @formbricks/database exec dotenv -e ../../.env -- tsx ../../.pr-assets/eng-7426/qa-seed.ts
```

```bash
pnpm go
```

Log in as `admin@formbricks.com` / `Password#123`. The seed script prints both survey URLs. Re-run it
whenever you want both surveys back in their starting state.

Both surveys are published (In progress) and in English (default) and German. Each response has a
hidden field `qa` (A1…A6, B1…B6), shown on its response card, so you can tell them apart.

## Survey B "Already renamed": every reader

The seed stores "Apple" → "Green apple" and "Apfel" → "Grüner Apfel" as already renamed, so the old texts
are earlier texts. "Gift" is one option's English text and the other option's German text (German for
"poison").

**Summary**

- [ ] **Favourite fruit?**: Green apple 4, Banana 1, and the note "1 answer doesn't match any option, so
      it isn't counted here." (B5 answered "Mango").
- [ ] **What did you get?**: Gift 3, Poison 3. A German "Gift" (B2) counts as Poison.
- [ ] **Which fruits do you buy?**: Green apple 3, Banana 3, Other 2. Other's values are Kiwi and Durian,
      not Apple.
- [ ] **Rank these fruits**: 5 responses; Green apple is ranked, with no separate "Apple" entry.
- [ ] **How do you rate these?**:
  - Gift: Good 100%, from 2 answers.
  - Poison: Good 50%, Bad 50%.
  - Price: Good 66.67%, Bad 33.33%. B1's "Cost: OK" counts as Price: Good.
  - The note says "2 answers don't match any option" (B5's "Meh" and B6's "Mystery" row).

**Filters** (Responses or Summary → Filter; the count is "N results")

- [ ] Favourite fruit? includes "Green apple" → 4 (B1–B4)
- [ ] What did you get? includes "Gift" → 3 (B1, B4, B5); includes "Poison" → 3 (B2, B3, B6)
- [ ] Which fruits do you buy? includes all of "Green apple" and "Other" → 1 (B1); includes "Other" → 2
      (B1, B5)
- [ ] Rank these fruits includes all of "Green apple" and "Banana" → 5 (all but B5)
- [ ] Matrix row Gift = Good → 2 (B1, B4); Price = Good → 2 (B1, B3); Poison = Good → 1 (B2)

**Response cards** (Responses tab)

- [ ] B2's matrix shows exactly two lines, "Gift: Gut" (the Poison row in German) and "Preis: Schlecht",
      with no "Geschenk" line.
- [ ] B1 shows "Apple" as given; the answer text is not rewritten.

**Exports** (Summary → Export, once as CSV and once as XLSX)

- [ ] For B1–B4, Favourite fruit? identifies the apple option (answer code 1, or option ID `apple`),
      whatever text they were answered with.
- [ ] Matrix row columns: B2's answer is under the Poison row only, and B4's ("Geschenk: Gut") is under the
      Gift row only. Nothing is duplicated across both rows.
- [ ] B1's "Cost: OK" is under the Price row.

## Survey A "Rename me": the editor

Before any change: Favourite fruit? is Apple 3, Banana 1, Cherry 2, and a filter on "Apple" finds 3
(A1, A2, A4).

**Unlock and rename**

- [ ] Each option, matrix row and matrix column has a lock button. It looks like a clickable button, not
      greyed out.
- [ ] Favourite fruit? → Apple → lock → confirm in the popover. The field becomes editable. Change it to
      "Green apple" and save. The save succeeds.
- [ ] Summary: Green apple 3, Banana 1, Cherry 2. The A4 German "Apfel" answer is still counted. No unmapped
      note.
- [ ] A filter on "Green apple" finds 3 (A1, A2, A4).
- [ ] German: Language tab → Manage translations, unlock Apple's German text, change "Apfel" to "Grüner
      Apfel", save. The summary still shows 3.
- [ ] Matrix: unlock row "Price", rename it to "Cost", and unlock column "Good", rename it to "Great";
      save. Cost shows Great 66.67% / Bad 33.33% from 6 answers, unchanged.
- [ ] Response card A1 still shows the texts as answered (Apple, Price: Good).

**Refusals**

- [ ] Change an option without unlocking it: the field stays locked; there is no way to type into it.
- [ ] Unlock Cherry and rename it "Banana": the save is refused with "“Banana” is or was the text of the
      option “Banana” in this question…".
- [ ] After the Apple → Green apple rename, unlock Banana and rename it "Apple": the save is refused,
      naming "Green apple".
- [ ] Deleting an option is still not possible on the published survey, as before this PR.
- [ ] Optional edge: unlock a German option text, clear it, disable German on the Language tab, then
      save. The refusal asks you to write the text it changes to, not to unlock it again.

**Draft surveys are untouched**

- [ ] Create a new survey and leave it in draft: options have no lock and save freely.

## v3 API (optional)

Uses the key from `SEED_API_KEY` above.

```bash
KEY=fbk_qa7426localtestkey; URL=http://localhost:3000/api/v3/surveys/clqaeng7426renameme00001
```

```bash
curl -s -H "x-api-key: $KEY" $URL | jq '{blocks: (.data.blocks | .[0].elements[2].choices[2].label.en = "Sour cherry")}' > /tmp/patch.json
```

- [ ] Without an unlock, the PATCH returns 422 `immutable_option_text`. Its `reason` ends with the exact
      entry to add.

```bash
curl -s -X PATCH -H "x-api-key: $KEY" -H "content-type: application/json" -d @/tmp/patch.json $URL | jq '.invalid_params'
```

- [ ] With the entry, the PATCH returns 200, and the option comes back with
      `"earlierLabels": {"en": ["Cherry"]}`.

```bash
jq '. + {unlockedOptionTexts: [{elementId: "rank", list: "choices", optionId: "cherry", language: "en"}]}' /tmp/patch.json > /tmp/patch2.json
```

```bash
curl -s -X PATCH -H "x-api-key: $KEY" -H "content-type: application/json" -d @/tmp/patch2.json $URL | jq '.data.blocks[0].elements[2].choices[2]'
```

## Covered by automated tests only

- Two saves racing on one published survey: the second gets a 409. The window is milliseconds; see
  `service.test.ts` and `patch.test.ts`.
- The 20-renames-per-language cap (`published-lock.test.ts`).
- Real-Postgres filter behaviour: `pnpm --filter @formbricks/web test:integration response-filter`.
- Full editor flow: `npx dotenv -e .env -- npx playwright test survey.spec.ts -g "ADR 0069"`.
