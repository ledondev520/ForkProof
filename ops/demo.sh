#!/usr/bin/env bash
# Local-only edit of actual terminal capture. Never starts a VM or fabricates timing.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${1:-} =~ ^fp-[a-f0-9]{16}$ ]]
dir=runs/$1
python3 ops/record.py "$dir"
cd "$dir"
filter=''
times=(0 25 65 110 145 170)
for i in 0 1 2 3 4; do
  filter+="drawtext=font=monospace:fontcolor=0xCBFCE5:fontsize=31:line_spacing=18:x=70:y=55:expansion=none:textfile=chapter-$i.txt:enable='gte(t,${times[i]})*lt(t,${times[i+1]})',"
done
ffmpeg -nostdin -n -v error -f lavfi -i 'color=c=0x081C25:s=1920x1080:r=24:d=170' \
  -vf "${filter%,}" -an -c:v libx264 -pix_fmt yuv420p -movflags +faststart demo.mp4
ffprobe -v error -show_entries format=duration -of csv=p=0 demo.mp4 | awk '{ok=($1==170)} END {exit !ok}'
