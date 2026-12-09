"""Pack the sherpa-onnx KWS model into the Emscripten preload format @sherpaw/kws reads.

Writes, into client/public/models/kws-zh-en/:
  preload.data          the four model files concatenated
  preload.js.metadata   {"files":[{"filename","start","end"},...],"remote_package_size":N}
  en.phone              the model's word -> phones lexicon (copied unchanged)

This is the same layout as the upstream pack on Hugging Face
(moeru-ai/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20, install/bin/wasm/), but with
the chunk-16 INT8 encoder and joiner the spike measured (docs/plans/
2026-10-22-sherpa-wake-engine.md), where the upstream pack ships fp32. No emsdk needed.

Usage (stdlib only):
  python -X utf8 scripts/pack-kws-model.py <model dir>
where <model dir> is the extracted sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.
"""
import json
import pathlib
import shutil
import sys

STEM = "epoch-13-avg-2-chunk-16-left-64"
# (path inside the module's virtual filesystem, source file name). Order matches the
# upstream pack.
FILES = [
    ("/decoder.onnx", f"decoder-{STEM}.onnx"),
    ("/encoder.onnx", f"encoder-{STEM}.int8.onnx"),
    ("/joiner.onnx", f"joiner-{STEM}.int8.onnx"),
    ("/tokens.txt", "tokens.txt"),
]
OUT = pathlib.Path(__file__).resolve().parent.parent / "public" / "models" / "kws-zh-en"


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: pack-kws-model.py <model dir>")
    src = pathlib.Path(sys.argv[1])
    missing = [name for _, name in FILES + [("", "en.phone")] if not (src / name).is_file()]
    if missing:
        sys.exit(f"missing in {src}: {', '.join(missing)}")

    OUT.mkdir(parents=True, exist_ok=True)
    entries = []
    offset = 0
    with open(OUT / "preload.data", "wb") as data:
        for vfs_name, name in FILES:
            blob = (src / name).read_bytes()
            data.write(blob)
            entries.append({"filename": vfs_name, "start": offset, "end": offset + len(blob)})
            offset += len(blob)
    metadata = {"files": entries, "remote_package_size": offset}
    (OUT / "preload.js.metadata").write_text(json.dumps(metadata, separators=(",", ":")), encoding="utf-8")
    shutil.copyfile(src / "en.phone", OUT / "en.phone")
    print(f"wrote {OUT} ({offset} bytes packed)")


if __name__ == "__main__":
    main()
