---
name: demo-video
description: Record a narrated demo video of a feature from the real local app, as scripted Chrome frames timed to a local voiceover and joined with ffmpeg. Use when asked for a demo, showcase, tour, walkthrough or explainer video of a feature.
compatibility: Needs the app running locally with seed data, Chrome, ffmpeg, uv, and an Apple Silicon Mac for the voice (Kokoro through MLX).
---

# demo-video

The video is **scripted**: a scene is code that drives the real app in headless Chrome and decides how
long each frame stays on screen. Video time never depends on how fast the page was, so every **beat**
(one thing the viewer should notice) lands on the sentence that names it, and a scene can be recorded
again alone. The voice is rendered first, because its timings are what the scenes are timed against.

Output: a 1920×1080, 30 fps MP4 with a caption band above the page, a teal highlight and a cursor.

## Inputs

- The feature, who the video is for, and roughly how long it should be.
- The app on `http://localhost:3000` signed in as the seed admin (`DEMO_VIDEO_APP_URL` overrides it), plus
  any local site the feature shows on, such as a page that loads the website SDK.
- The data the scenes show. Create it before recording, through the app's API, with names that read well
  on screen.

Work in `.scratch/videos/<slug>/` (git-ignored). The scripts stay in this skill's `scripts/` folder; the
working folder holds only this video's files. Commands below are run from the working folder, after
`SKILL=../../../.agents/skills/demo-video`.

## Procedure

### 1. Write the script

Write `script.md`: a table of scenes, each with one idea, what is on screen, and where it is recorded
(a slide, the app, a site). Then write the narration into `vo-lines.json`
(`scripts/vo-lines.example.json` shows the shape): per scene, a list of sentences, one beat each.

- Sentences are short and spoken; product terms follow `GLOSSARY.md`.
- Open with what the viewer will see, close with one sentence that sums it up.
- A scene with a long interaction (filling a form, answering a survey) needs narration that long, or
  the scene runs past its voice in silence.
- Words the voice reads oddly get a spoken form under `say` (`"CSS": "C S S"`).

Done when every sentence names something the scene can show at that moment.

### 2. Look at the real screens

Before scripting a scene, open the page it records in Playwright and note what is there: take a
screenshot, list the buttons, tabs and menu items with their accessible names, and check where a widget
mounts (light DOM, a shadow root, an iframe). Scenes find elements by role and text, so this is where
their locators come from.

Done when each beat has a locator you have seen match.

### 3. Render the voice

```bash
uv run $SKILL/scripts/voiceover.py vo-lines.json vo
```

It writes `vo/scene-NN.wav` and `vo/timings.json` (the second each sentence starts at, and each scene's
length). `--voice` picks another Kokoro voice, `--scenes 3,4` renders only those. The first run downloads
the Python packages and the model. Listen to one scene before recording all of them.

### 4. Sign in

```bash
node $SKILL/scripts/auth.mjs
```

It signs in as the seed admin and writes `auth.json`. Once per working folder: repeated sign-ins are
rate-limited.

### 5. Write and record the scenes

Copy `scripts/scenes.example.mjs` to `scenes.mjs` and write one function per scene. Read
[RECORDER.md](RECORDER.md) first: it has the recorder's API and the traps of recording a real page.

```bash
node scenes.mjs 2
```

Record one scene at a time while writing it. Done when every scene records with no `failed` line and no
`late by` warning (a beat that started after its sentence).

### 6. Check every scene

```bash
python3 $SKILL/scripts/sheet.py 2 sheet-02.jpg 3 9 14
```

The contact sheet shows the frames on screen at those seconds; pick the seconds just after each beat.
Look at it. Check that each caption matches its frame, each highlight frames the whole thing it points
at, nothing overlaps the caption band, and the page shows no error, spinner or half-loaded state. Fix
the scene and record it again.

Done when you have looked at a sheet of every scene after its last recording.

### 7. Assemble

```bash
sh $SKILL/scripts/assemble.sh <slug>.mp4
```

It encodes each scene with its voice and joins them; scene numbers after the file name encode only
those again. Then check the result itself: its length against the sum of the scenes, one frame taken
from the final file, and that the audio is not silent (`ffmpeg -i <slug>.mp4 -af volumedetect -vn -f
null -`).

### 8. Hand over

Send the MP4. Say how long it is, which scenes were recorded from where, and what recording changed in
the local data.

## Done when

- Every sentence of the narration has its beat on screen while it is spoken.
- Every scene's contact sheet has been looked at after its last recording.
- The final file plays at 1920×1080 with sound, and its length is the sum of its scenes.
- The hand-over names what recording changed in the local data.

## Guardrails

- Recording is real use. A click counts, a submitted form is stored, a shown widget counts as shown.
  Record against local seed data only, and say what it changed.
- In an editor, change what a scene needs and leave Save, Publish and Delete alone unless the scene is
  about them and the record is one you created for the video.
- The seed credentials are read from the repo's seed constants by `auth.mjs`; keep them, and
  `auth.json`, out of replies and commits.
- The video stays in `.scratch/` until the user asks for it somewhere else.
