"""Smart Turn v3 end-of-turn worker (isolated child process).

Communicates via stdin/stdout using line-delimited JSON, matching stt-worker.py.

  -> {"cmd":"warm","id":"0"}
  <- {"id":"0","ready":true}
  -> {"cmd":"score","id":"1","audio":"<base64 PCM16 16kHz mono>"}
  <- {"id":"1","p":0.83,"feat_ms":6,"infer_ms":27}
  <- {"id":"1","error":"..."}            on failure

WHY ITS OWN PROCESS (measured in spikes/unified-stt, do not "simplify" this):
running end-of-turn scoring inside a process that also serves streaming STT
inflates feature extraction from ~30 ms to ~2200 ms. onnxruntime releases the
GIL for the whole Run(), but the numpy feature pipeline re-acquires it
constantly and loses to the STT worker thread -- so a THREAD is not enough, it
needs a separate process. The parent additionally pins BLAS to one thread
(see turn-service.js), without which numpy's threaded matmul oversubscribes the
cores transcribe.cpp's ggml workers already hold (261 ms -> 6 ms).

The feature pipeline is a numpy port of Pipecat's vendored Whisper feature
extractor plus local_smart_turn_v3.py's truncate/pad helper. It is verified
against the app's own golden fixtures (test/turn-engine-golden.test.js):
features to 5.5e-6 max abs diff, scores matching exactly.

Model I/O (smart-turn-v3.2-cpu.onnx):
  input  "input_features" float32 [1, 80, 800]  (Whisper log-mel)
  output "logits"         float32 [1, 1]        ALREADY a sigmoid probability.
"""
import base64
import codecs
import json
import sys
import time

import numpy as np

if sys.platform == 'win32':
    sys.stdout = codecs.getwriter('utf-8')(sys.stdout.buffer)
    sys.stderr = codecs.getwriter('utf-8')(sys.stderr.buffer)

SAMPLE_RATE = 16000
N_FFT = 400
HOP_LENGTH = 160
N_MELS = 80
MEL_FLOOR = 1e-10
NORM_VARIANCE_EPS = 1e-7
TARGET_SAMPLES = SAMPLE_RATE * 8      # the model reads the last 8 seconds
NUM_FREQ_BINS = N_FFT // 2 + 1        # 201
OUTPUT_FRAMES = 800


def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + '\n')
    sys.stdout.flush()


# --------------------------------------------------------------------------- #
# Slaney mel scale (matches transformers.audio_utils)
# --------------------------------------------------------------------------- #
def _hz_to_mel(f):
    f = np.asarray(f, dtype=np.float64)
    return np.where(f >= 1000.0,
                    15.0 + np.log(np.maximum(f, 1e-30) / 1000.0) * (27.0 / np.log(6.4)),
                    (3.0 * f) / 200.0)


def _mel_to_hz(mel):
    mel = np.asarray(mel, dtype=np.float64)
    return np.where(mel >= 15.0,
                    1000.0 * np.exp((np.log(6.4) / 27.0) * (mel - 15.0)),
                    (200.0 * mel) / 3.0)


def _build_mel_filters():
    num_points = N_MELS + 2
    mel_freqs = _hz_to_mel(0.0) + (_hz_to_mel(SAMPLE_RATE / 2.0) - _hz_to_mel(0.0)) \
        * np.arange(num_points) / (num_points - 1)
    filter_freqs = _mel_to_hz(mel_freqs)
    fft_freqs = (SAMPLE_RATE / 2) * (np.arange(NUM_FREQ_BINS) / (NUM_FREQ_BINS - 1))
    filter_diff = np.diff(filter_freqs)
    enorm = 2.0 / (filter_freqs[2:] - filter_freqs[:-2])
    down = -(filter_freqs[None, :N_MELS] - fft_freqs[:, None]) / filter_diff[None, :N_MELS]
    up = (filter_freqs[None, 2:] - fft_freqs[:, None]) / filter_diff[None, 1:]
    return np.maximum(0.0, np.minimum(down, up)) * enorm[None, :]


_MEL_FILTERS = _build_mel_filters()
_HANN = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT) / N_FFT)


def compute_whisper_log_mel(audio):
    """Raw 16 kHz mono float PCM -> float32 log-mel features, shape (80, 800)."""
    if audio.size == 0:
        raise ValueError('audio must be non-empty')

    # Keep the LAST 8 s, or zero-pad AT THE START (speech sits at the tail).
    n = audio.shape[0]
    if n > TARGET_SAMPLES:
        x = audio[n - TARGET_SAMPLES:].astype(np.float64)
    else:
        x = np.zeros(TARGET_SAMPLES, dtype=np.float64)
        if n:
            x[TARGET_SAMPLES - n:] = audio

    mean = x.mean()
    x = (x - mean) / np.sqrt(((x - mean) ** 2).mean() + NORM_VARIANCE_EPS)

    padded = np.pad(x, N_FFT // 2, mode='reflect')
    num_frames = (padded.shape[0] - N_FFT) // HOP_LENGTH + 1
    frames = np.lib.stride_tricks.sliding_window_view(padded, N_FFT)[::HOP_LENGTH]
    frames = frames[:num_frames] * _HANN[None, :]
    power = np.abs(np.fft.rfft(frames, n=N_FFT, axis=1)) ** 2

    mel = np.maximum(MEL_FLOOR, _MEL_FILTERS.T @ power.T)
    log_spec = np.log10(mel[:, :OUTPUT_FRAMES])
    floor = log_spec.max() - 8.0
    return ((np.maximum(log_spec, floor) + 4.0) / 4.0).astype(np.float32)


class Detector:
    def __init__(self, model_path):
        import onnxruntime as ort
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(model_path, sess_options=opts,
                                            providers=['CPUExecutionProvider'])
        self.input_name = self.session.get_inputs()[0].name

    def score(self, audio):
        t0 = time.perf_counter()
        feats = compute_whisper_log_mel(audio)[None, :, :]
        t1 = time.perf_counter()
        out = self.session.run(None, {self.input_name: feats})
        t2 = time.perf_counter()
        raw = float(np.asarray(out[0]).reshape(-1)[0])
        if not np.isfinite(raw):
            raise ValueError('non-finite turn score')
        return min(1.0, max(0.0, raw)), (t1 - t0) * 1000, (t2 - t1) * 1000


def main():
    if len(sys.argv) < 2:
        send({'id': '0', 'error': 'usage: turn-worker.py <model-path>'})
        return 1
    detector = Detector(sys.argv[1])

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception as e:
            send({'id': None, 'error': f'bad json: {e}'})
            continue

        req_id = msg.get('id')
        cmd = msg.get('cmd')
        try:
            if cmd == 'warm':
                # Force the ONNX graph to allocate now, so the first real check
                # in a conversation does not pay the cold start.
                detector.score(np.zeros(SAMPLE_RATE, dtype=np.float32))
                send({'id': req_id, 'ready': True})
            elif cmd == 'score':
                raw = base64.b64decode(msg['audio'])
                audio = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768.0
                p, feat_ms, infer_ms = detector.score(audio)
                send({'id': req_id, 'p': round(p, 4),
                      'feat_ms': round(feat_ms), 'infer_ms': round(infer_ms)})
            else:
                send({'id': req_id, 'error': f'unknown cmd: {cmd}'})
        except Exception as e:
            send({'id': req_id, 'error': str(e)})
    return 0


if __name__ == '__main__':
    sys.exit(main())
