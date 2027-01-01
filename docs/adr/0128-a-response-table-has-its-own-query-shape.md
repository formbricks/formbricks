# A Response table has its own query shape

A Response table shows one row per response, but Cube only returns grouped rows of at most five dimensions, and a response's answers are separate Feedback Records. So a Response table is the one chart type whose stored and public query is not the Cube query ([ADR-0001](0001-public-chart-query-is-the-cube-query.md)): it holds columns, filters, a date range and a sort, with a validator of its own. The server reads it in two steps, a page of response ids and then those responses' records, and pivots them into rows. Filters and the date range keep the Cube format, so dashboard filters and Dashboard Viewer access apply as they do on every other chart.

## Considered Options

- **A Cube query, with the columns in the display settings**: keeps one query shape on paper, rejected because display settings would then decide which data is read, and field checks would have to look in two places.
- **A Hub endpoint that pivots in SQL**: faster reads, rejected because dashboard filters and Dashboard Viewer access would have to be rebuilt outside Cube.
- **Grouped rows, as in the first demo build**: needs no new shape, rejected because identical comments on one day merge into one row and a comment cannot stand next to its score.

## Consequences

- Filters choose responses, not cells: a response is listed when any of its records passes, and then all its columns are filled. "Sentiment is negative" therefore keeps a row's NPS score and its positive comment too.
- Dashboard Viewer access binds both steps, so the second read never returns a record the viewer's conditions leave out.
- A column names one or more questions of the same answer type, because each survey in a dataset has its own question ids and one "NPS" column has to cover them all.
- Sentiment, Emotions and Topic belong to an answer, so a cell lists every distinct value the response has.
- Only collected at, number answers and embedded data can be sorted by, with responses that lack a value last. Equal values are ordered newest first.
- A response that answered none of the table's questions is left out unless the editor turns on "Show responses without answers". The option lives in the display settings, but the server applies it: leaving the rows out in the browser would break paging and the count.
- Code that reads `Chart.query` must check the chart type before treating it as a Cube query.
