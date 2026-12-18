#!/bin/sh
# Turns frames/scene-NN/list.txt (from the scenes file) plus vo/scene-NN.wav into clips/scene-NN.mp4, then
# joins every clip into OUT. Frames are rendered at 2× and scaled down here, for sharp text. A scene lasts
# as long as the longer of its frames and its voice; each clip fades in and out on the stage colour.
# Usage, from the video's working folder: sh assemble.sh OUT.mp4 [NN …]
#   NN … are the scenes to encode again; the join always uses every clip.
set -e
out_file=${1:?usage: assemble.sh OUT.mp4 [scene numbers]}
shift
mkdir -p clips
scenes=${*:-$(ls frames | sed 's/scene-//')}
for s in $scenes; do
  n=$(printf "scene-%02d" "$((10#$s))")
  list="frames/$n/list.txt"
  v=$(awk '/^duration/ {t += $2} END {printf "%.3f", t}' "$list")
  a=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "vo/$n.wav")
  d=$(echo "if ($v > $a) $v else $a" | bc)
  out=$(echo "$d - 0.7" | bc)
  ffmpeg -v error -y -f concat -safe 0 -i "$list" -i "vo/$n.wav" \
    -vf "scale=1920:1080:flags=lanczos,fps=30,tpad=stop_mode=clone:stop_duration=5,fade=t=in:st=0:d=0.7:color=0xfaf9f5,fade=t=out:st=$out:d=0.7:color=0xfaf9f5,format=yuv420p" \
    -af "apad" -c:v libx264 -preset slow -crf 18 -c:a aac -b:a 160k -ar 48000 -t "$d" "clips/$n.mp4"
  echo "$n ${d}s"
done
ls clips/scene-*.mp4 | sed "s|clips/\(.*\)|file '\1'|" > clips/list.txt
ffmpeg -v error -y -f concat -safe 0 -i clips/list.txt -c copy -movflags +faststart "$out_file"
echo "$out_file $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$out_file")s"
