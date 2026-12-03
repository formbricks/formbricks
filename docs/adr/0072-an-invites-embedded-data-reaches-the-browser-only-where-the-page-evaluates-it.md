# An invite's Embedded Data reaches the browser only where the page evaluates it

An invite's Embedded Data is private: it is not in the link, and the server writes it onto the response (ADR 0071). Some of it still has to reach the browser, because the survey runs there. The call that opens an invite (ADR 0070) returns a value only when something the browser itself evaluates reads its field: a rule's conditions (logic, start logic, show-if), the inputs and expressions of a Set value, a Pre-select answer, and recall in any text the page shows, including an ending's button link and redirect URL. A field used only by a quota or as the recipient of a follow-up email is evaluated on the server, so its value stays there.

The server works this out at every open, from the survey as it is then, with one function that the editor also uses to warn an author that a field's values become visible to respondents. Nothing about it is stored on the survey or on the field.

The invite's values pass the same ingest contract as values from a link's parameters, against the survey at that moment, both when the invite is opened and when its response is created. A field removed since the invite was made is skipped. A field locked since keeps its fixed value, and the invite's value is skipped. A value that no longer fits a changed type is stored as it is and flagged. The invite is not rewritten, so a field that is declared or unlocked again before the response is created gets its value back.

For a field the invite holds, the invite wins over the link's parameter of the same name, in the browser's logic and on the response. A field the invite doesn't hold is filled from the link as on any survey link, unless it is locked. The built-in country gets no rule of its own: it is Survey info, not Embedded Data, and comes from the link's `country` parameter or from the CDN. A survey can't declare a field of that name, so an invite can't hold one. Only a survey that declared its own `country` field before the name was reserved has one, and there it is a declared field like any other.

## Considered Options

- **Sending every value to the browser**: no usage check at all, but a score, a segment or an internal ID on the invite could be read by anyone who opens the link.
- **A "visible to the browser" switch on each field**: explicit, but a field used in logic with the switch off would break the survey, so the switch could only repeat what the survey already says.
- **A list kept on the survey and written when it is saved**: saves walking the survey at each open, but it is a second copy that can go stale, and every path that changes a survey would have to write it.
- **Evaluating logic and recall on the server**: no value would leave it, but the survey runtime evaluates both in the browser, also offline.
- **Refusing to remove or lock a field while invites hold values for it**: the editor would be blocked by data its author can't see.
- **Cleaning the invites when the survey is saved**: a bulk write on every save, and a field that comes back would have lost its values.
- **An invite key that sets the built-in country**: mixes Survey info with Embedded Data, and the link's `country` parameter already does it.

## Consequences

- The code that finds where a field is used leaves the editor for shared code, without UI imports, so the server can run it.
- Adding logic or recall on a field makes its values visible on every invite opened afterwards, including invites made earlier. The editor's warning is the only notice.
- A value the respondent's browser never received can still decide a quota or address a follow-up email.
- An invite can hold values that never reach a response, when their field was removed or locked.
- A link parameter for a field the invite holds is ignored without an error.
- To set a respondent's country, the link carries `country` as a parameter; the invite can't.
