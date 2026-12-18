#!/bin/sh
# Turns frames/scene-NN/list.txt (from the scenes file) plus vo/scene-NN.wav into clips/scene-NN.mp4, then
# joins every clip into OUT. Frames are rendered at 2× and scaled down here, for sharp text. A scene lasts
# as long as the longer of its frames and its voice; each clip fades in and out on the stage colour.
# Usage, from the video's working folder: sh assemble.sh OUT.mp4 [NN …]
#   NN … are the scenes to encode again; the join always uses the clip of every recorded scene.
set -e
out_file=${1:?usage: assemble.sh OUT.mp4 [scene numbers]}
shift
. frames/stage.env # WIDTH, HEIGHT, FPS and BACKGROUND, written by the recorder
mkdir -p clips
all=$(ls -d frames/scene-* | sed 's|frames/scene-||')
for s in ${*:-$all}; do
  n=$(printf "scene-%02d" "$(echo "$s" | sed 's/^0*//')")
  list="frames/$n/list.txt"
  frames_s=$(awk '/^duration/ {t += $2} END {printf "%.3f", t}' "$list")
  voice_s=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "vo/$n.wav")
  length=$(echo "if ($frames_s > $voice_s) $frames_s else $voice_s" | bc)
  fade_out_at=$(echo "$length - 0.7" | bc)
  ffmpeg -v error -y -f concat -safe 0 -i "$list" -i "vo/$n.wav" \
    -vf "scale=$WIDTH:$HEIGHT:flags=lanczos,fps=$FPS,tpad=stop_mode=clone:stop_duration=5,fade=t=in:st=0:d=0.7:color=$BACKGROUND,fade=t=out:st=$fade_out_at:d=0.7:color=$BACKGROUND,format=yuv420p" \
    -af "apad" -c:v libx264 -preset slow -crf 18 -c:a aac -b:a 160k -ar 48000 -t "$length" "clips/$n.mp4"
  echo "$n ${length}s"
done
# Join the clips of the scenes that exist now; a clip left over from a removed scene stays out.
: > clips/list.txt
for s in $all; do echo "file 'scene-$s.mp4'" >> clips/list.txt; done
ffmpeg -v error -y -f concat -safe 0 -i clips/list.txt -c copy -movflags +faststart "$out_file"
echo "$out_file $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$out_file")s"
