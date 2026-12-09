"""
Probe local llama.cpp / llama-swap vision models with a REAL screenshot.

Answers one question the Live Assist vision stage depends on: is there a small
model on this box that can read a screen well enough to be worth routing frames
to? Hosted options are either rate-limited (zen_bridge/mimo-v2.5-free) or
deprecated (openrouter qwen free), so local is the remaining path.

Usage:
  python -X utf8 test/manual/local-vision-probe.py                 # the small shortlist
  python -X utf8 test/manual/local-vision-probe.py <model-id> ...  # specific ids
"""
import base64
import io
import json
import sys
import time
import urllib.request

BASE = "http://localhost:8077/v1"

# Smallest first. llama-swap loads on demand, so the first call to each pays a
# model swap on top of inference.
SHORTLIST = [
    "lmstudio/Qwen3-VL-4B-Instruct",
    "lmstudio/Qwen3-VL-8B-Instruct",
    "bartowski/gemma-4-E2B-Q6_K_L",
    "bartowski/gemma-4-E4B-Q5_K_L",
    "bartowski/Qwen3.5-4B-Q8_0",
]

# The same instruction the shipped reader uses, trimmed to its contract: report
# what is on screen, do not solve. A model that ignores this is not usable here
# even if its OCR is good.
PROMPT = (
    "You are looking at a screenshot of a person's screen. They just said:\n"
    '"""\nwhat am I looking at right now, and is there any error visible?\n"""\n\n'
    "Report ONLY what is on the screen that bears on what they said. Quote "
    "on-screen text VERBATIM when it matters. If the answer is not visible, say "
    "exactly that. Do not advise, teach or solve."
)


def grab_screen(long_edge=1280, quality=70):
    from PIL import ImageGrab
    im = ImageGrab.grab().convert("RGB")
    w, h = im.size
    s = long_edge / max(w, h)
    if s < 1:
        im = im.resize((round(w * s), round(h * s)))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=quality)
    return im.size, buf.getvalue()


def ask(model, jpeg, timeout=600):
    body = json.dumps({
        "model": model,
        "max_tokens": 400,
        "temperature": 0,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url", "image_url": {
                    "url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()}},
            ],
        }],
    }).encode()
    req = urllib.request.Request(
        BASE + "/chat/completions", data=body,
        headers={"Content-Type": "application/json"})
    started = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        payload = json.loads(r.read())
    return time.time() - started, payload


def main():
    models = sys.argv[1:] or SHORTLIST
    size, jpeg = grab_screen()
    print(f"frame: {size[0]}x{size[1]}, {len(jpeg)//1024} KB jpeg q70\n")
    for model in models:
        print(f"=== {model} ===")
        try:
            secs, payload = ask(model, jpeg)
            text = (payload.get("choices") or [{}])[0].get("message", {}).get("content") or ""
            usage = payload.get("usage") or {}
            print(f"{secs:.1f}s, {len(text)} chars, "
                  f"prompt={usage.get('prompt_tokens')} completion={usage.get('completion_tokens')}")
            print(text.strip()[:1200] or "(EMPTY)")
        except Exception as err:  # noqa: BLE001 - a probe reports every failure shape
            print(f"FAILED: {type(err).__name__}: {err}")
        print()


if __name__ == "__main__":
    main()
