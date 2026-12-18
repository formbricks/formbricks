// Scenes of a demo video, timed to vo/timings.json. Copy this file into the video's working folder
// (.scratch/videos/<slug>/, which the import below assumes) as scenes.mjs and replace the scenes.
// Usage, from the working folder: node scenes.mjs [scene numbers…]
//
// A scene gets the recorder, the second each voiceover line starts at, and the scene's length. It shows
// the first frame with snap(), then for each line waits with at(L[i]) and acts. RECORDER.md has the API.
// For a scene on a visitor's website, load its local address and pass run() a `hold` selector for what
// appears there on its own.
import { APP, run } from "../../../.agents/skills/demo-video/scripts/record.mjs";

const scenes = {
  // A slide: elements with class "rv" start invisible and reveal() fades them in.
  1: async (r, L) => {
    await r.setStage(`<div class="frame center">
      <div class="kicker rv a">Surveys</div>
      <h1 class="rv a">Where surveys live</h1>
      <div class="sub rv b">A short tour of the survey list.</div></div>`);
    await r.snap();
    await r.at(L[0]);
    await r.reveal(".a", 1);
    await r.at(L[1]);
    await r.reveal(".b", 1);
  },

  // The real app: find elements with Playwright locators on r.frame, never by fixed coordinates.
  2: async (r, L) => {
    await r.loadPage(APP, { kicker: "The survey list" });
    const f = r.frame;
    await r.snap();
    await r.at(L[0]);
    await r.caption("Every survey of the workspace");
    const list = await r.hl(await r.box(f.getByRole("link", { name: "Surveys" }), 8));
    await r.at(L[1] - 0.4);
    await r.off(list);
    await r.caption("A new survey starts here");
    const button = f.getByRole("link", { name: /new survey/i }).or(f.getByRole("button", { name: /new survey/i }));
    await r.showCursor(1200, 800);
    const b = await r.box(button, 8);
    await r.moveTo(b.x + b.w / 2, b.y + b.h / 2);
    await r.hl(b);
  },

  3: async (r, L) => {
    await r.setStage(`<div class="frame center"><h1 class="rv a">That's where surveys live</h1></div>`);
    await r.snap();
    await r.at(L[0]);
    await r.reveal(".a", 1);
  },
};

await run(scenes);
