r"""release_models(): free the Whisper models after a batch WITHOUT destroying them.

Destroying a CUDA model after Whisper's temperature fallback aborts the
process (see whisper_provider._never_destroy), so a CUDA model is UNLOADED --
its VRAM released -- and left alive. CPU models are simply dropped.

Run:
  uv --directory "C:\Users\user\.pi\agent\skills\yt-intelligence" \
     run python -X utf8 -m pytest scripts/tests/test_whisper_release.py -q
"""
import os
import sys

SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from transcript_providers import whisper_provider


class _Inner:
    def __init__(self):
        self.unloaded = False

    def unload_model(self):
        self.unloaded = True


class _FakeWhisperModel:
    def __init__(self):
        self.model = _Inner()


def test_release_unloads_cuda_models_and_empties_the_cache(monkeypatch):
    gpu, cpu = _FakeWhisperModel(), _FakeWhisperModel()
    monkeypatch.setattr(whisper_provider, "_MODELS", {
        ("small", "cuda", "int8_float32"): gpu,
        ("small", "cpu", "int8"): cpu,
    })
    whisper_provider.release_models()
    assert gpu.model.unloaded is True
    assert cpu.model.unloaded is False
    assert whisper_provider._MODELS == {}


def test_release_with_nothing_loaded_is_a_no_op(monkeypatch):
    monkeypatch.setattr(whisper_provider, "_MODELS", {})
    whisper_provider.release_models()
    assert whisper_provider._MODELS == {}
