"""Contact sheet for one recorded scene: the frames on screen at the given times, tiled two wide, so a
scene can be checked without playing it.

usage, from the video's working folder: python3 sheet.py SCENE OUT.jpg [t1 t2 …]
With no times it picks six, evenly spaced.
"""
import subprocess
import sys

scene, out = int(sys.argv[1]), sys.argv[2]
files, durations = [], []
for line in open(f"frames/scene-{scene:02d}/list.txt"):
    if line.startswith("file"):
        files.append(line.split("'")[1])
    elif line.startswith("duration"):
        durations.append(float(line.split()[1]))
total = sum(durations)
times = [float(t) for t in sys.argv[3:]] or [total * (i + 0.5) / 6 for i in range(6)]

picks = []
for t in times:
    elapsed = 0.0
    for file, duration in zip(files, durations):
        elapsed += duration
        if elapsed >= t:
            picks.append(file)
            break
    else:
        picks.append(files[-2])

args = ["ffmpeg", "-v", "error", "-y"]
for pick in picks:
    args += ["-i", pick]
n = len(picks)
if n == 1:
    args += ["-vf", "scale=960:-1"]
else:
    scale = "".join(f"[{i}:v]scale=960:540[v{i}];" for i in range(n))
    layout = "|".join(f"{(i % 2) * 960}_{(i // 2) * 540}" for i in range(n))
    args += ["-filter_complex", scale + "".join(f"[v{i}]" for i in range(n)) + f"xstack=inputs={n}:layout={layout}"]
subprocess.run(args + ["-frames:v", "1", "-q:v", "4", out], check=True)
print(out, [round(t, 1) for t in times], f"of {total:.1f}s")
