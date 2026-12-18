---
name: demo-video
description: Record a narrated demo video of a feature from the real local app. Use when asked for a video that shows or explains a feature.
compatibility: Needs the app running locally with seed data, Chrome, ffmpeg, uv, and an Apple Silicon Mac for the voice (Kokoro through MLX).
---

# demo-video

The video is **scripted**: a scene is code that drives the real app in headless Chrome and decides how
long each frame stays on screen. Video time never depends on how fast the page was, so every **beat**
(one thing the viewer should notice) lands on the sentence that names it, and a scene can be recorded
again alone. The voice is rendered before the scenes, because they are timed against it.

Output: a 1920×1080, 30 fps MP4 with a caption band above the page, a teal highlight and a cursor.

## Inputs

- The feature, who the video is for, and roughly how long it should be.
- The app on `http://localhost:3000` with seed data (`DEMO_VIDEO_APP_URL` names another local address).
- The data the scenes show. Create it before recording, through the app's API, with names that read well
  on screen.

Work in `.scratch/videos/<slug>/` (git-ignored) and run every command below from there. The scripts stay
in this skill; `S` in the commands stands for `../../../.agents/skills/demo-video/scripts`, which you
write out in full, since a shell variable does not last from one command to the next.

## Procedure

### 1. Outline the scenes

Write `script.md`: a table of scenes, each with one idea, what is on screen, and where it is recorded: a
slide, the app, or a visitor's website (step 3). Open with what the viewer will see and close on a
slide that sums it up.

Done when every scene has one idea and a place to record it.

### 2. Sign in

```bash
node S/auth.mjs
```

It signs the recorder's browser in as the seed admin and writes `auth.json`. Once per working folder:
repeated sign-ins are rate-limited.

Done when it prints `signed in`.

### 3. Look at the real screens

Scenes find elements by role and text, so learn each page before writing against it:

```bash
node S/probe.mjs http://localhost:3000/<path> probe.png --click "Settings"
```

It saves a screenshot and prints every button, link, tab, menu item and field with its accessible
name, and where widgets mount (shadow roots, iframes). Each `--click` presses a control first, to see a
tab, a dialog or a menu. Look at the screenshot.

A scene on a visitor's website needs a site: copy `S/site.example.html` to `site/index.html`, give it
content that suits the story, serve it in the background with `node S/serve.mjs site`, and probe
`http://localhost:8777/` the same way.

Done when each planned beat has an element whose name you have seen in a probe.

### 4. Write and render the narration

Write `vo-lines.json` (`S/vo-lines.example.json` shows the shape): per scene, a list of sentences, one
beat each.

- Sentences are short and spoken; product terms follow `GLOSSARY.md`.
- A scene with a long interaction (filling a form, answering a survey) needs narration that long, or it
  runs past its voice in silence.
- Words the voice reads oddly get a spoken form under `say` (`"CSS": "C S S"`).

```bash
uv run S/voiceover.py vo-lines.json vo
```

It writes `vo/scene-NN.wav` and `vo/timings.json`: the second each sentence starts at, and each scene's
length. `--voice` picks another Kokoro voice, `--scenes 3,4` renders only those. The first run downloads
the Python packages and the model.

Done when `vo/timings.json` has an entry for every scene, and the lengths add up to roughly the length
asked for.

### 5. Write and record the scenes

Copy `S/scenes.example.mjs` to `scenes.mjs` and write one function per scene. Read
[RECORDER.md](RECORDER.md) first: it has the recorder's API and the traps of recording a real page.

```bash
node scenes.mjs 2
```

Record one scene at a time while writing it.

Done when every scene records with no `failed` line and no `late by` warning (a beat that started
after its sentence).

### 6. Check every scene

```bash
python3 S/sheet.py 2 sheet-02.jpg 3 9 14
```

The contact sheet shows the frames on screen at those seconds; pick the seconds just after each beat,
and look at it. Each caption matches its frame, each highlight frames the whole thing it points at,
nothing covers the caption band, and the page shows no error, spinner or half-loaded state. Fix the
scene and record it again.

Done when you have looked at a sheet of every scene after its last recording.

### 7. Assemble

```bash
sh S/assemble.sh <slug>.mp4
```

It encodes each scene with its voice and joins them; scene numbers after the file name encode only
those again.

Done when the length it prints is the sum of the scenes, a frame taken from the final file shows what
that second should, and `ffmpeg -i <slug>.mp4 -af volumedetect -vn -f null -` reports a mean volume
above -50 dB.

### 8. Hand over

Send the MP4 with its length, which scenes were recorded from where, and what recording changed in the
local data.

## Guardrails

- Recording is real use: a click counts, a submitted form is stored, a shown widget counts as shown.
  Record against local seed data only.
- In an editor, change what a scene needs and leave Save, Publish and Delete alone unless the scene is
  about them and the record is one you created for the video.
- `auth.mjs` reads the seed credentials itself; keep them and `auth.json` out of replies and commits.
- The video stays in `.scratch/` until the user asks for it somewhere else.
