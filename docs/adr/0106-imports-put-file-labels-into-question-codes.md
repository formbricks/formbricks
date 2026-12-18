# Imports put file labels into question codes, not Question IDs

A Qualtrics or document import (Word, Excel, CSV) gives every question a random Question ID, as the editor does, and puts the file label (`Q1a`, or the number a questionnaire gives a question) into its question code, lowercased and cleaned up (runs of spaces, `.` and `-` become `_`; no prefix is ever added). Qualtrics `RecodeValues` and a document's option codes (`1 = Yes`) become answer codes the same way. A label or value that is still invalid, or taken, or refused by the survey's code checks falls back to the default code and gets a line in the import report, so an import never produces a survey that can't save. Before this, imports used the file label as the Question ID. Because a question code may not equal another question's ID (ADR 0021), defaults then skipped `q2`…`q8` when those IDs existed, and renumbering codes after removing a question could clash with an ID that can never change. Qualtrics itself keeps the two apart: its `QID` is internal and fixed, and the export tag is the editable name, which is what a question code is.

## Considered Options

- **Keep file labels as Question IDs and drop the `clashes_question_id` rule**: rejected because older surveys still have IDs that look like codes, and an ID and a code that read the same but name different questions confuse anyone reading an export.
- **Keep file labels as IDs and let users rename a Question ID before launch**: rejected for the same reason ADR 0021 rejected an editable ID: responses are stored under it.

## Consequences

- A Formbricks file and an Excel export keep their IDs: they are ours, and their "Update" import finds questions by ID.
- Surveys imported before this change keep their name-like IDs, so `clashes_question_id` stays. Revisit it once no survey has them.
