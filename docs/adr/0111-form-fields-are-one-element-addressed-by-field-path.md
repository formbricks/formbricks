# Form fields are one element, and each field is addressed by a path

A question that asks for several labelled short texts ("Organization name", "Website") is one new element type, `formFields`, holding 1 to 20 `fields` the creator defines. Its answer is a record from field id to text that holds only the filled fields, so relabelling, reordering or translating a field never moves an answer. Whatever reads one field on its own names it in one of two ways: a path, `<element id>.<field id>`, where a single string is needed (a recall token, an email recipient, a prefill parameter), and `leftOperand.meta.fieldId` next to the element id in a condition. Neither id may hold a dot, so a path splits one way only. Each field also has a field code, `q5_1` by default, which names its export column and its webhook key and locks on publish like a question code (ADR 0021). Contact Info and Address stay as they are.

## Considered Options

- **Several open text elements in one block**: this already works, and it is what a creator falls back to today. Rejected because each input is then a question, with its own headline, number, summary card and required message, and a page of five blanks reads as five questions.
- **Free fields inside Contact Info or Address**: rejected because their answers are arrays by position with a fixed list of keys that contact mapping, exports and the SDKs read. Adding, removing or moving a field would change what a stored position means.
- **An array answer, as Contact Info has**: rejected for the same reason: a field moved or deleted on a live survey would shift the answers after it.
- **A field id that is unique in the survey, with no element id beside it**: rejected because every reader that looks a reference up by element, such as "is it asked before this question", would need a second index, and an imported or generated field id such as `email` would clash with an element or Embedded Data field.

## Consequences

- A whole form can only be tested for submitted or skipped. The text operators need a field, and a form is never the right-hand side of a comparison.
- The element's `required` is derived from its fields on every write. A client that sends it alone changes nothing.
- A field code may have 40 characters rather than a question code's 30, so the default stays valid for the longest question code.
- A field's text is found by id and never by label, so labels stay editable after publishing.
- An app version that doesn't know `formFields` rejects a survey that has one, which matters while pods of two releases serve together.
