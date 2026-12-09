#!/bin/bash
# Build the seven journey WAVs with the project's OWN kokoro TTS.
#
#   bash test/manual/_voice-acoustic-synth.sh <port> <outdir>
#
# TTS must be enabled on that server first, or /api/tts/synthesize answers
# "TTS is disabled in Voice settings":
#   curl -X PUT localhost:<port>/api/voice -H 'Content-Type: application/json' \
#        -d '{"output":{"enabled":true,"backend":"kokoro"}}'
#
# Kokoro emits 24 kHz; the wake detector reads 16 kHz mono, so every file is
# resampled. The LEAD silence gives openWakeWord context before the phrase and
# the TAIL is long on purpose -- Chromium LOOPS the fake capture file, and a
# short tail makes the utterance repeat inside the settle window (which once
# made a correct view-then-fallback chain look like a failed assertion).
set -euo pipefail

PORT="${1:-3198}"
OUT="${2:-$(dirname "$0")/_artifacts/voice-wavs}"
BASE="http://127.0.0.1:${PORT}"
FFMPEG="${FFMPEG:-ffmpeg}"
mkdir -p "$OUT"

say() { # say <slug> <text> <lead_s> <tail_s>
  local slug="$1" text="$2" lead="$3" tail="$4"
  local body
  body=$(python -X utf8 -c 'import json,sys; print(json.dumps({"text": sys.argv[1]}))' "$text")
  curl -sf --max-time 300 -X POST "${BASE}/api/tts/synthesize" \
    -H 'Content-Type: application/json' -d "$body" -o "${OUT}/raw_${slug}.wav"
  "$FFMPEG" -y -i "${OUT}/raw_${slug}.wav" -ar 16000 -ac 1 -c:a pcm_s16le "${OUT}/sp_${slug}.wav" 2>/dev/null
  if [ "$lead" != "0" ] || [ "$tail" != "0" ]; then
    "$FFMPEG" -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t "$lead" -c:a pcm_s16le "${OUT}/lead_${slug}.wav" 2>/dev/null
    "$FFMPEG" -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t "$tail" -c:a pcm_s16le "${OUT}/tail_${slug}.wav" 2>/dev/null
    printf "file 'lead_%s.wav'\nfile 'sp_%s.wav'\nfile 'tail_%s.wav'\n" "$slug" "$slug" "$slug" > "${OUT}/l_${slug}.txt"
    ( cd "$OUT" && "$FFMPEG" -y -f concat -safe 0 -i "l_${slug}.txt" -c copy "${slug}.wav" 2>/dev/null )
  fi
  echo "  ${slug} synthesized"
}

echo "synthesizing journey WAVs into ${OUT}"
say j1 "Hey Jarvis. Agent anita. Check the deploy. Send it."      2 45
say j2 "Hey Jarvis. Check the deploy. Send it."                     2 45
say j3 "Hey Jarvis. Switch to anita. Send it."                     2 45
say j4 "Hey Jarvis. Dictate. Buy milk and eggs. Send it."           2 45
say j5 "Hey Jarvis. Switched to anita. Check the deploy. Send it." 2 45
say j7 "Hey Jarvis. What time is it. Send it."                      2 45
# j9: a VIEW phrase spoken WITH a payload (owner case D). The payload must land
# in the composer of the view being ENTERED -- the surface that has not
# rendered when the delivery layer seeds, which is the timing no jsdom test can
# represent (2026-08-27: 19 chars reached NO composer in the live room).
say j9 "Hey Jarvis. Switch to anita. Check the deploy. Send it."   2 45
# j10: an endword turn that never says an end phrase, for the CEILING journey.
# The run file swaps the throwaway root to endword with a short maxTurnMs, so
# the ceiling fires in-test; the affirmative-close rule says it must PRESERVE
# to the composer and deliver NOTHING (the 2026-08-27 room leak, inverted).
say j10 "Hey Jarvis. Please draft the plan for tomorrow morning."   2 45

# Journey 6 is TWO utterances in ONE file: Chromium picks the capture file as a
# launch flag, so one browser cannot say two different things. The 9 s gap lets
# the first turn settle and the view move before the second is spoken.
echo "  building the chain (j6)"
say c1 "Hey Jarvis. Switch to anita. Send it." 0 0
say c2 "Hey Jarvis. Check the deploy. Send it." 0 0
"$FFMPEG" -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t 2  -c:a pcm_s16le "${OUT}/g2.wav"  2>/dev/null
"$FFMPEG" -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t 9  -c:a pcm_s16le "${OUT}/g9.wav"  2>/dev/null
"$FFMPEG" -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t 45 -c:a pcm_s16le "${OUT}/g45.wav" 2>/dev/null
printf "file 'g2.wav'\nfile 'sp_c1.wav'\nfile 'g9.wav'\nfile 'sp_c2.wav'\nfile 'g45.wav'\n" > "${OUT}/l_j6.txt"
( cd "$OUT" && "$FFMPEG" -y -f concat -safe 0 -i "l_j6.txt" -c copy "j6.wav" 2>/dev/null )
echo "  j6.wav (chain) built"
echo "done -- 9 journey WAVs in ${OUT}"
