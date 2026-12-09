"""Feature-level parity for the Smart Turn worker (run with the app's python).

    python -X utf8 test/turn-worker-golden.test.py

Why this exists SEPARATELY from the Node acceptance test: model SCORES depend on
the onnxruntime build (the app's interpreter has 1.24.4; the reference scores in
the fixtures were produced elsewhere), so scores drift by ~0.003 between runtimes
even with identical inputs. The log-mel FEATURES do not -- they are pure numpy
and are the actual thing a DSP port can get wrong (off-by-one frames, pad
direction, filter normalization). So correctness of the port is asserted HERE at
the feature level, and the Node test asserts the end-to-end service behavior with
a tolerance appropriate to runtime variance.

Mirrors the existing test/stt-worker-transcribe-cpp.test.py convention.
"""
import base64
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / 'scripts' / 'dashboard' / 'server' / 'lib' / 'turn-worker.py'
FIXTURES = (ROOT / 'scripts' / 'dashboard' / 'client' / 'src' / 'lib'
            / '__fixtures__' / 'smart-turn-golden.json')

FEATURE_TOL = 1e-5   # the verified ports land at ~5.5e-6


def load_worker():
    spec = importlib.util.spec_from_file_location('turn_worker', WORKER)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    tw = load_worker()
    golden = json.loads(FIXTURES.read_text())

    def f32(b64):
        return np.frombuffer(base64.b64decode(b64), dtype='<f4')

    worst = 0.0
    failed = False
    for case in golden['cases']:
        audio = f32(case['audioB64']).astype(np.float64)
        expected = f32(case['featuresB64'])
        got = tw.compute_whisper_log_mel(audio).reshape(-1)

        if got.shape != expected.shape:
            print(f"{case['name']:28} SHAPE {got.shape} != {expected.shape}")
            failed = True
            continue
        diff = float(np.max(np.abs(got - expected)))
        worst = max(worst, diff)
        ok = diff <= FEATURE_TOL
        failed = failed or not ok
        print(f"{case['name']:28} feat_maxdiff={diff:.3e}  {'ok' if ok else 'FAIL'}")

    print(f"\nworst feature diff {worst:.3e} (tol {FEATURE_TOL:.0e})")
    print('RESULT:', 'FAIL' if failed else 'PASS')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
