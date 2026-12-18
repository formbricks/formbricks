# The recorder

Reference for writing scenes against `scripts/record.mjs`. A scenes file defines
`const scenes = { 1: async (r, L, D) => {…}, … }` and ends with `await run(scenes, options)`. `r` is the
recorder, `L[i]` the second the scene's i-th voiceover sentence starts at, `D` the scene's length.

## Time

Video time is a number the recorder keeps, `r.t`. Nothing advances it but the calls below; waiting for
the real page costs none.

| Call | What it does |
| --- | --- |
| `r.snap()` | Takes a frame. The first call of every scene, once its first picture is ready. |
| `r.hold(s)` | Keeps the last frame on screen `s` more seconds. |
| `r.at(T)` | Holds until second `T`. Warns `late by` if the scene is already past it. |
| `r.tween(dur, fn)` | Calls `fn(eased, linear)` for each frame of `dur` seconds, with a frame after each. |
| `r.step(fn)` | Runs `fn`, then one frame. |
| `r.settle(ms, shown)` | Waits `ms` of real time for the page, then one frame held `shown` seconds. |

The shape of a scene: `snap`, then per sentence `await r.at(L[i])` followed by that sentence's beats.
A `late by` warning means the beats before a sentence take longer than the sentence before it: shorten
their holds, or give the scene more narration.

## Stage

The stage is a 1920×1080 page. A scene fills it with a slide or with a framed real page.

- `r.setStage(html)` puts a slide on it. It styles `<h1>` and `<h2>` and the classes `frame` (padded
  full-size column), `center`, `kicker`, `sub` and `rv` (starts invisible). `r.reveal(".a", dur)` fades and lifts `rv` elements in;
  `r.fade(sel, to, dur)` changes an opacity. A video's own slide layouts go in `run`'s `stageCss`.
- `r.loadPage(url, { width, kicker, wait })` frames a real page in the box under the caption band.
  `width` is the page's layout width (1440 by default); the box scales it. The app shows its
  small-screen notice below 1024, so stay at 1280 or more.
- `r.nav(url)` navigates the framed page and costs no video time; `r.cutTo(url)` fades the box out and
  in around the navigation.
- `r.kicker(text)` sets the small line of the caption band, `r.caption(text)` cross-fades the large one.
  A caption is a few words naming the beat, not the sentence again; about 60 characters fit.

## Finding and pointing at things

`r.frame` is the framed page as a Playwright frame. Find elements with its locators
(`r.frame.getByRole("button", { name: "Save" })`), which also reach into open shadow roots.

- `r.box(locator, pad)` gives the element's rectangle **on the stage**, ready for the calls below.
  `r.union([a, b], pad)` gives the rectangle around several.
- A text locator's box is as wide as the text. To frame a whole card or row, take the union of its first
  and last texts, then set `x` and `w` to the panel's own: `rect(x, y, w, h)` converts the page's layout
  pixels to the stage. `pageBox` holds the box's place on the stage (`x`, `y`, `W`, `H`) and the scale
  (`s`).
- `r.hl(box)` fades in a highlight and returns its id; `r.pill(text, x, y, "teal")` a label;
  `r.setPill(id, text)` changes one (a countdown); `r.off(id, …)` fades them out.
- `r.showCursor(x, y)`, `r.moveTo(x, y)`, `r.hideCursor()` move the drawn cursor.
- `r.click(locator, { settle })` moves the cursor to the element, clicks it for real, draws a ripple and
  takes a frame after `settle` milliseconds. Pass `act` to do something else than a click at that point.
- `r.type(locator, text)` fills a real field one character per frame.

## Things that appear on their own

A widget that shows after a delay, a fetch or an animation appears in real time, which the recorder
does not follow. Pass its selector in `run(scenes, { hold: [".my-widget"] })`: matching elements, and
children of `<body>` whose shadow root contains a match, stay invisible from the moment they mount.
`r.revealHeld(dur)` waits until one exists and fades it in, at the moment the scene chooses. A drawn
countdown pill before it stands in for the real wait. Held elements stay hidden for clicks too.

## `run` options

`dir` (working folder, default the current one), `auth` (a Playwright storage-state file, default
`auth.json` there, used when it exists), `hold` (above), `pageCss` (CSS added to every framed page, for
hiding a dev-only box), `stageCss` (CSS added to the stage, for a video's own slide layouts).

## Traps

- **One browser per scene.** Each scene starts with empty site storage and only the sign-in from
  `auth.json`, so "already seen" state never leaks between scenes, and a scene cannot build on the one
  before it.
- **The app is framed from its own origin.** The stage is served at a made-up path of the app's origin so
  the app accepts the frame and its session cookie. Another local site frames fine unless it sends its
  own `X-Frame-Options`.
- **Fresh data may not show on a site yet.** The website SDK's configuration is cached for a minute, on
  the server and in the browser; wait that long after creating what a site scene shows.
- **Lazy lists.** A row past the first page needs its "Load more" clicked, then
  `locator.scrollIntoViewIfNeeded()`, both before the scene's first `snap`.
- **Menus and dialogs** need a real moment to open: give `r.click` a `settle` of 700 or more, and check
  the contact sheet for a half-open one.
- **Renumbering.** A scene's number names its voice, frames and clip. After removing or renumbering a
  scene, delete its `frames/scene-NN/` folder, or the old recording is joined in.
- **Slow first load.** The dev server compiles a route on its first visit; a scene that fails on a
  timeout often passes when recorded again.
