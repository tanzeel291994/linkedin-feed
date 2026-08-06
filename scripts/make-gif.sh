#!/usr/bin/env bash
# Turn a screen recording into a README-sized GIF.
#
#   ./scripts/make-gif.sh ~/Desktop/recording.mov docs/demo.gif
#
# Two passes on purpose. A single-pass GIF uses a fixed 256-colour web palette
# and turns clean UI gradients into banded mud; generating a palette from the
# actual footage first is the difference between "looks like the app" and
# "looks like a 2004 forum avatar".
#
# For LinkedIn itself, do NOT use this — upload the .mov/.mp4 directly. LinkedIn
# plays video natively, autoplays it muted, and a GIF of the same clip is
# several times larger for worse quality. GIF is for the GitHub README, where
# video needs an upload step and a GIF just works.
set -euo pipefail

IN="${1:?usage: make-gif.sh <input.mov> [output.gif] }"
OUT="${2:-docs/demo.gif}"
WIDTH="${WIDTH:-1000}"   # plenty for a README; halve the file size at 800
FPS="${FPS:-12}"         # UI demos read fine at 12; 15 if there's fast motion

mkdir -p "$(dirname "$OUT")"
PALETTE="$(mktemp -t palette).png"
trap 'rm -f "$PALETTE"' EXIT

echo "→ analysing colours"
ffmpeg -v warning -i "$IN" \
  -vf "fps=${FPS},scale=${WIDTH}:-1:flags=lanczos,palettegen=stats_mode=diff" \
  -y "$PALETTE"

echo "→ encoding"
ffmpeg -v warning -i "$IN" -i "$PALETTE" \
  -lavfi "fps=${FPS},scale=${WIDTH}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle" \
  -y "$OUT"

SIZE=$(du -h "$OUT" | cut -f1)
echo "✓ $OUT — $SIZE"
[ "${SIZE%M*}" -ge 10 ] 2>/dev/null && cat <<'WARN'

  Over 10MB. GitHub will still serve it, but it will be slow on the README.
  Try: WIDTH=800 FPS=10 ./scripts/make-gif.sh ...
  or trim the clip — 15 seconds is usually plenty.
WARN
exit 0
