# Option text unlocks on a published survey and keeps its earlier texts

On a published survey an editor can unlock one option text (one option, in one language) and change it. Responses still store the text the respondent saw, not an option id, so the server keeps the text it replaced on the option as an earlier text (`earlierLabels`, per language), and every reader matches an answer against an option's current texts first and its earlier texts second, the response's language before any other. Answers given before a rename therefore stay on their option and keep its answer code in the summary, the response filters, the Analysis export and everywhere else that maps text to an option. This replaces the part of ADR 0020 that kept option text locked until ENG-4020 lands: market-research customers must fix and reword translations on live surveys, and storing option ids in responses is still too far-reaching to wait for.

The published lock stays on the server. A save names the option texts the editor deliberately unlocked (`unlockedOptionTexts`: question, option list, option id, language), and the lock check lifts the text lock for exactly those. The internal survey save and the v3 survey writes accept the list, so MCP tools get it through v3; the v1 management API does not, and keeps refusing option text changes.

## Considered Options

- **Let renamed answers fall out** (the first draft of ENG-7426): rejected because on a question with an Other option the old text is read as an Other write-in, which silently codes those answers wrongly.
- **Store option ids in responses** (ENG-4020): still the long-term answer, still too large for now.
- **Drop the server check for option text**: rejected because the lock should catch accidental changes from every write path, not only the editor.
- **One `unlock: true` flag on a save**: rejected because it lets one confirmation change every option text in the survey, including changes nobody confirmed.

## Consequences

- Only the server writes `earlierLabels`. On a save it adds the replaced text of a launched option in that language, carries the stored list over by option id and ignores whatever the client sends, so a client that does not know the field cannot wipe it. The list is capped per language.
- No option may take a text that another option of the same question has or had in that language, in the editor or on the server; otherwise one stored answer could match two options. The refusal names the option that had the text.
- Two options may share a text in different languages, so an answer is always read in its response's language: a filter on an option matches each of its texts only in the response languages where that text names it, and each key of a matrix answer belongs to one row.
- A save of a published survey writes only onto the revision it read, because it derives the earlier texts from it; a save that raced another gets a conflict and has to reload.
- Carried-forward options follow their source in the editor (ENG-7427): unlocking a source option's text unlocks its carried copies too, so the rename reaches them, and each copy still keeps its own lock and earlier texts. Through the API, copies stay as they are written.
- On a question without an Other option, the summary counts the answers that match no current or earlier text (Unmapped values, one per selected value or matrix cell) and says so; on a question with Other, those answers stay Other write-ins.
- Earlier texts are kept, never shown to respondents, and never shown in the editor except in the refusal above. They do not record who changed the text or when; the audit log does, where it is turned on.
- The field lives in the survey's JSON, so it needs no migration. During a rolling upgrade a pod on the old version drops the field it does not know when it saves a survey.
