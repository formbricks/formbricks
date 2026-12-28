# A response's distribution is checked, and refused rather than dropped

The link page reads the distribution from its route and passes its ID to the browser, which sends it with the display and the response. The server checks that it belongs to the survey and is Active, on create and on every submit, and refuses the write otherwise. That is how pausing one distribution stops people halfway through, the same way pausing the survey does. An invite's response takes the distribution from the invite and ignores what the browser sends.

This deliberately differs from `creativeId`, which is dropped without an error when it doesn't check out: a creative only attributes, while a distribution also decides whether the link is open.
