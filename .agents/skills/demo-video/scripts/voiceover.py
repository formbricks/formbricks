# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "mlx-audio==0.4.7",
#   "misaki[en]==0.9.4",
#   "torch==2.11.0",  # misaki's spaCy pipeline calls torch.jit.script, which later releases dropped
#   "spacy==3.8.21",
#   "transformers==5.18.0",
#   "en-core-web-sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl",
#   "soundfile",
#   "numpy",
#   "huggingface-hub",
# ]
# ///
"""Render every scene's voiceover with Kokoro (on Apple Silicon, through MLX), one WAV per scene.

usage: uv run voiceover.py LINES_JSON OUT_DIR [--voice af_heart] [--speed 0.9] [--scenes 3,4]

LINES_JSON is a list of {"scene": 1, "name": "title", "lines": ["One sentence.", …]}. An optional top-level
form {"say": {"CSS": "C S S"}, "scenes": […]} adds spoken forms for words the voice reads oddly.

Writes OUT_DIR/scene-NN.wav and OUT_DIR/timings.json: when each line starts in its scene, and the scene
length. The recorder times every beat off that file, so render the voice before recording.
"""
import argparse
import json
import os

import numpy as np
import soundfile as sf
from huggingface_hub import hf_hub_download
from mlx_audio.tts.utils import load_model

MODEL = "mlx-community/Kokoro-82M-bf16"
SR = 24000
LEAD_IN_S = 0.6
SENTENCE_PAUSE_S = 1.2
TAIL_S = 1.6  # breath before the next scene

parser = argparse.ArgumentParser()
parser.add_argument("lines_json")
parser.add_argument("out_dir")
parser.add_argument("--voice", default="af_heart")
parser.add_argument("--speed", type=float, default=0.9)
parser.add_argument("--scenes", default="")
args = parser.parse_args()

doc = json.load(open(args.lines_json))
scenes, say = (doc["scenes"], doc.get("say", {})) if isinstance(doc, dict) else (doc, {})
wanted = {s for s in args.scenes.split(",") if s}
os.makedirs(args.out_dir, exist_ok=True)

# The voice is passed as a file: by name, the pipeline looks it up online on every run.
voice = hf_hub_download(MODEL, f"voices/{args.voice}.safetensors")
lang = "b" if args.voice.startswith("b") else "a"  # b… voices are British, the rest American
model = load_model(MODEL)


def silence(seconds):
    return np.zeros(int(SR * seconds), dtype=np.float32)


timings = {}
for scene in scenes:
    if wanted and str(scene["scene"]) not in wanted:
        continue
    parts, starts = [silence(LEAD_IN_S)], []
    for i, line in enumerate(scene["lines"]):
        starts.append(round(sum(len(p) for p in parts) / SR, 3))
        for word, spoken in say.items():
            line = line.replace(word, spoken)
        for result in model.generate(text=line, voice=voice, speed=args.speed, lang_code=lang):
            parts.append(np.asarray(result.audio, dtype=np.float32))
        if i < len(scene["lines"]) - 1:
            parts.append(silence(SENTENCE_PAUSE_S))
    parts.append(silence(TAIL_S))
    path = os.path.join(args.out_dir, f"scene-{scene['scene']:02d}.wav")
    sf.write(path, np.concatenate(parts), SR)
    total = round(sum(len(p) for p in parts) / SR, 3)
    timings[str(scene["scene"])] = {"starts": starts, "duration": total}
    print(f"{path} {total}s")

timings_path = os.path.join(args.out_dir, "timings.json")
merged = json.load(open(timings_path)) if os.path.exists(timings_path) else {}
merged.update(timings)
json.dump(merged, open(timings_path, "w"), indent=1)
